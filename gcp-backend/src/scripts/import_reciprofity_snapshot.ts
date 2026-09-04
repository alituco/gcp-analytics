import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

import type { Pool, PoolClient } from "pg";

import { loadEnvironment } from "../config/loadEnvironment";

export const SUPPORTED_EXPORT_SCHEMA_VERSION = 1;
const BATCH_SIZE = 250;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const BRAND_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_PATTERN = /^[+-]?\d+(?:\.\d+)?$/;

export const DATASET_CONTRACT = {
  recipes: ["brand_key", "source_snapshot_id", "recipe_id"],
  ingredients: ["brand_key", "source_snapshot_id", "ingredient_id"],
  products: ["brand_key", "source_snapshot_id", "product_id"],
  recipe_components: ["brand_key", "source_snapshot_id", "component_row_id"],
  conversions: ["brand_key", "source_snapshot_id", "conversion_row_id"],
  recipe_price_history: ["brand_key", "source_snapshot_id", "history_row_id"],
  ingredient_price_history: [
    "brand_key",
    "source_snapshot_id",
    "history_row_id",
  ],
  product_price_history: ["brand_key", "source_snapshot_id", "history_row_id"],
} as const;

export type DatasetName = keyof typeof DATASET_CONTRACT;
type JsonObject = Record<string, unknown>;

type DatasetManifest = {
  file: string;
  row_count: number;
  bytes: number;
  sha256: string;
  primary_key: string[];
};

export type ReciprofityManifest = {
  export_schema_version: number;
  snapshot_id: string;
  brand_key: string;
  source: {
    run_id: string;
    completed_at: string;
    stable_snapshot: boolean;
    history?: { run_id?: string; completed_at?: string };
  };
  catalog: {
    file: string;
    bytes: number;
    sha256: string;
    catalog_schema_version: number;
    generated_at?: string;
  };
  datasets: Record<DatasetName, DatasetManifest>;
  validation: { valid: boolean; errors?: unknown[] };
  [key: string]: unknown;
};

export type InspectedSnapshot = {
  directory: string;
  manifest: ReciprofityManifest;
  manifestSha256: string;
  manifestPath: string;
  datasetPaths: Record<DatasetName, string>;
};

export type ExistingImportRun = {
  manifest_sha256: string;
  status: string;
};

export type ExistingRunDecision = "load" | "noop";

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`${label} must be a non-empty string`);
  return text;
}

function requirePositiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return Number(value);
}

function requireNonnegativeSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(`${label} must be a nonnegative safe integer`);
  }
  return Number(value);
}

function requireOptionalPositiveSafeInteger(
  value: unknown,
  label: string,
): number | null {
  if (value === null || value === undefined) return null;
  return requirePositiveSafeInteger(value, label);
}

function requireHash(value: unknown, label: string): string {
  const hash = requiredText(value, label);
  if (!SHA256_PATTERN.test(hash)) {
    throw new Error(`${label} must be a lowercase SHA-256 hash`);
  }
  return hash;
}

function requireDateOrNull(value: unknown, label: string): void {
  if (value === null) return;
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) {
    throw new Error(`${label} must be an ISO YYYY-MM-DD string or null`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${label} is not a valid calendar date`);
  }
}

function requireDecimalOrNull(value: unknown, label: string): void {
  if (value === null) return;
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) {
    throw new Error(`${label} must be a base-10 decimal string or null`);
  }
}

function requireBoolean(value: unknown, label: string): void {
  if (typeof value !== "boolean") throw new Error(`${label} must be boolean`);
}

function requireArray(value: unknown, label: string): void {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
}

function requireTextArray(value: unknown, label: string): void {
  requireArray(value, label);
  if (!(value as unknown[]).every((item) => typeof item === "string")) {
    throw new Error(`${label} must contain only strings`);
  }
}

function sameStringArray(left: readonly string[], right: unknown): boolean {
  return (
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function safeChildPath(
  directory: string,
  file: unknown,
  label: string,
): string {
  const fileName = requiredText(file, label);
  if (path.basename(fileName) !== fileName) {
    throw new Error(`${label} must be a plain filename`);
  }
  return path.join(directory, fileName);
}

async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest("hex");
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function forEachNdjsonRow(
  filePath: string,
  callback: (
    row: JsonObject,
    line: string,
    lineNumber: number,
  ) => Promise<void> | void,
): Promise<number> {
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim()) throw new Error(`${filePath}:${lineNumber} is blank`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(
        `${filePath}:${lineNumber} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isObject(parsed)) {
      throw new Error(`${filePath}:${lineNumber} must contain a JSON object`);
    }
    await callback(parsed, line, lineNumber);
  }
  return lineNumber;
}

function validateCommonRow(
  row: JsonObject,
  dataset: DatasetName,
  lineNumber: number,
  manifest: ReciprofityManifest,
): void {
  const label = `${dataset}.ndjson:${lineNumber}`;
  if (row.brand_key !== manifest.brand_key) {
    throw new Error(`${label} brand_key differs from manifest`);
  }
  if (row.source_snapshot_id !== manifest.snapshot_id) {
    throw new Error(`${label} source_snapshot_id differs from manifest`);
  }
  if (row.record_schema_version !== manifest.export_schema_version) {
    throw new Error(`${label} record_schema_version differs from manifest`);
  }
  if (row.source_run_id !== manifest.source.run_id) {
    throw new Error(`${label} source_run_id differs from manifest`);
  }
  const expectedHistoryRunId = manifest.source.history?.run_id ?? null;
  if (row.history_run_id !== expectedHistoryRunId) {
    throw new Error(`${label} history_run_id differs from manifest`);
  }
}

function validateCurrentRecipe(row: JsonObject, label: string): void {
  requirePositiveSafeInteger(row.recipe_id, `${label}.recipe_id`);
  requiredText(row.name, `${label}.name`);
  requireHash(row.source_list_row_sha256, `${label}.source_list_row_sha256`);
  requiredText(row.source_show_path, `${label}.source_show_path`);
  requiredText(row.source_edit_path, `${label}.source_edit_path`);
  requireTextArray(row.categories, `${label}.categories`);
  requireDateOrNull(row.created_date, `${label}.created_date`);
  requireDateOrNull(row.updated_date, `${label}.updated_date`);
  requireDateOrNull(row.relayed_date, `${label}.relayed_date`);
  for (const field of [
    "sells_for_amount",
    "yield_cost_amount",
    "portion_cost_amount",
    "margin_fraction",
  ]) {
    requireDecimalOrNull(row[field], `${label}.${field}`);
  }
  for (const field of [
    "locked",
    "tied_to_active_production_order",
    "tied_to_any_production_order",
    "tied_to_in_production_production_order",
    "pricing_history_available",
  ]) {
    requireBoolean(row[field], `${label}.${field}`);
  }
  requireNonnegativeSafeInteger(
    row.no_unit_conversion_count,
    `${label}.no_unit_conversion_count`,
  );
  requireNonnegativeSafeInteger(
    row.too_many_units_count,
    `${label}.too_many_units_count`,
  );
}

function validateCurrentIngredient(row: JsonObject, label: string): void {
  requirePositiveSafeInteger(row.ingredient_id, `${label}.ingredient_id`);
  requiredText(row.name, `${label}.name`);
  requireHash(row.source_list_row_sha256, `${label}.source_list_row_sha256`);
  requiredText(row.source_show_path, `${label}.source_show_path`);
  requiredText(row.source_edit_path, `${label}.source_edit_path`);
  requireTextArray(row.categories, `${label}.categories`);
  requireArray(row.allergen_ids, `${label}.allergen_ids`);
  for (const [index, allergenId] of (row.allergen_ids as unknown[]).entries()) {
    requirePositiveSafeInteger(allergenId, `${label}.allergen_ids[${index}]`);
  }
  requireDateOrNull(row.created_date, `${label}.created_date`);
  requireDateOrNull(row.updated_date, `${label}.updated_date`);
  requireDecimalOrNull(row.current_cost_amount, `${label}.current_cost_amount`);
  requireDecimalOrNull(row.unit_cost_amount, `${label}.unit_cost_amount`);
  requireOptionalPositiveSafeInteger(
    row.primary_product_id,
    `${label}.primary_product_id`,
  );
  requireBoolean(row.contains_transactions, `${label}.contains_transactions`);
  requireBoolean(row.added_sugar, `${label}.added_sugar`);
  requireBoolean(
    row.pricing_history_available,
    `${label}.pricing_history_available`,
  );
}

function validateCurrentProduct(row: JsonObject, label: string): void {
  requirePositiveSafeInteger(row.product_id, `${label}.product_id`);
  requirePositiveSafeInteger(row.ingredient_id, `${label}.ingredient_id`);
  requireOptionalPositiveSafeInteger(row.vendor_id, `${label}.vendor_id`);
  requireDecimalOrNull(row.units_per_pack, `${label}.units_per_pack`);
  requireDecimalOrNull(
    row.as_purchased_price_amount,
    `${label}.as_purchased_price_amount`,
  );
  requireArray(row.locations, `${label}.locations`);
  requireArray(row.location_options, `${label}.location_options`);
  for (const field of [
    "used_in_recipe",
    "preferred",
    "broken_case",
    "location_response_captured",
  ]) {
    requireBoolean(row[field], `${label}.${field}`);
  }
}

function validateHistoryDate(row: JsonObject, label: string): void {
  requireDateOrNull(row.effective_date, `${label}.effective_date`);
  requireBoolean(row.date_missing, `${label}.date_missing`);
  if (row.date_missing !== (row.effective_date === null)) {
    throw new Error(`${label} date_missing does not match effective_date`);
  }
}

function detectRecipeCycle(adjacency: Map<number, number[]>): void {
  const visiting = new Set<number>();
  const visited = new Set<number>();
  const walk = (recipeId: number, pathIds: number[]): void => {
    if (visiting.has(recipeId)) {
      throw new Error(
        `recipe component graph contains a cycle: ${[...pathIds, recipeId].join(" -> ")}`,
      );
    }
    if (visited.has(recipeId)) return;
    visiting.add(recipeId);
    for (const childId of adjacency.get(recipeId) ?? []) {
      walk(childId, [...pathIds, recipeId]);
    }
    visiting.delete(recipeId);
    visited.add(recipeId);
  };
  for (const recipeId of adjacency.keys()) walk(recipeId, []);
}

export function assertReciprofityImportEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  allowProduction = false,
): void {
  const appEnvironment = String(environment.APP_ENV ?? "")
    .trim()
    .toLowerCase();
  const appProduction = ["1", "true", "yes", "y", "on"].includes(
    String(environment.APP_PRODUCTION ?? "")
      .trim()
      .toLowerCase(),
  );
  const productionImportConfirmed = ["1", "true", "yes", "y", "on"].includes(
    String(environment.RECIPROFITY_ALLOW_PRODUCTION_IMPORT ?? "")
      .trim()
      .toLowerCase(),
  );

  if (appEnvironment === "production") {
    if (!allowProduction) {
      throw new Error(
        "Production Reciprofity imports require the explicit --allow-production flag",
      );
    }
    if (!productionImportConfirmed) {
      throw new Error(
        "RECIPROFITY_ALLOW_PRODUCTION_IMPORT must be true for a production Reciprofity import",
      );
    }
    return;
  }

  if (appEnvironment !== "staging") {
    throw new Error(
      "Reciprofity imports require APP_ENV=staging or an explicitly authorized production import",
    );
  }
  if (allowProduction) {
    throw new Error("--allow-production cannot be used with APP_ENV=staging");
  }
  if (productionImportConfirmed) {
    throw new Error(
      "RECIPROFITY_ALLOW_PRODUCTION_IMPORT cannot be enabled outside production",
    );
  }
  if (appProduction) {
    throw new Error("APP_PRODUCTION must be false for a Reciprofity import");
  }
}

export function decideExistingRun(
  existing: ExistingImportRun | null,
  manifestSha256: string,
): ExistingRunDecision {
  if (!existing) return "load";
  if (existing.manifest_sha256 !== manifestSha256) {
    throw new Error(
      "source_snapshot_id already exists with a different manifest hash",
    );
  }
  if (["active", "validated", "superseded"].includes(existing.status)) {
    return "noop";
  }
  if (["loading", "failed"].includes(existing.status)) return "load";
  throw new Error(`unsupported existing import status: ${existing.status}`);
}

export async function inspectSnapshot(
  inputDirectory: string,
): Promise<InspectedSnapshot> {
  const directory = path.resolve(inputDirectory);
  const manifestPath = path.join(directory, "manifest.json");
  const manifestRaw = await readFile(manifestPath, "utf8");
  const manifestSha256 = sha256Text(manifestRaw);
  const parsed: unknown = JSON.parse(manifestRaw);
  if (!isObject(parsed))
    throw new Error("manifest.json must contain an object");
  const manifest = parsed as ReciprofityManifest;

  if (manifest.export_schema_version !== SUPPORTED_EXPORT_SCHEMA_VERSION) {
    throw new Error(
      `unsupported export_schema_version ${String(manifest.export_schema_version)}`,
    );
  }
  const brandKey = requiredText(manifest.brand_key, "manifest.brand_key");
  if (!BRAND_PATTERN.test(brandKey)) {
    throw new Error("manifest.brand_key must be lowercase snake case");
  }
  requiredText(manifest.snapshot_id, "manifest.snapshot_id");
  if (!isObject(manifest.source) || manifest.source.stable_snapshot !== true) {
    throw new Error("manifest must represent a stable source snapshot");
  }
  requiredText(manifest.source.run_id, "manifest.source.run_id");
  requiredText(manifest.source.completed_at, "manifest.source.completed_at");
  if (!isObject(manifest.catalog))
    throw new Error("manifest.catalog is missing");
  if (manifest.catalog.catalog_schema_version !== 1) {
    throw new Error("unsupported catalog_schema_version");
  }
  if (
    !Number.isSafeInteger(manifest.catalog.bytes) ||
    manifest.catalog.bytes < 0
  ) {
    throw new Error("manifest.catalog.bytes is invalid");
  }
  if (!isObject(manifest.validation) || manifest.validation.valid !== true) {
    throw new Error("manifest validation did not pass");
  }
  if ((manifest.validation.errors ?? []).length > 0) {
    throw new Error("manifest contains validation errors");
  }

  const catalogPath = safeChildPath(
    directory,
    manifest.catalog.file,
    "manifest.catalog.file",
  );
  const catalogStats = await stat(catalogPath);
  if (catalogStats.size !== manifest.catalog.bytes) {
    throw new Error("source_catalog.json byte count differs from manifest");
  }
  if (
    (await sha256File(catalogPath)) !==
    requireHash(manifest.catalog.sha256, "manifest.catalog.sha256")
  ) {
    throw new Error("source_catalog.json hash differs from manifest");
  }

  if (!isObject(manifest.datasets))
    throw new Error("manifest.datasets is missing");
  const expectedNames = Object.keys(DATASET_CONTRACT).sort();
  const actualNames = Object.keys(manifest.datasets).sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    throw new Error("manifest datasets do not match export schema version 1");
  }

  const datasetPaths = {} as Record<DatasetName, string>;
  const recipeIds = new Set<number>();
  const ingredientIds = new Set<number>();
  const productIngredients = new Map<number, number>();
  const ingredientPrimaryProducts: Array<[number, number]> = [];
  const componentReferences: Array<["recipe" | "ingredient", number, number]> =
    [];
  const conversionReferences: Array<["recipe" | "ingredient", number]> = [];
  const recipeHistoryParents: number[] = [];
  const ingredientHistoryParents: number[] = [];
  const productHistoryParents: Array<[number, number | null, string]> = [];
  const recipeAdjacency = new Map<number, number[]>();

  for (const dataset of expectedNames as DatasetName[]) {
    const details = manifest.datasets[dataset];
    if (!isObject(details))
      throw new Error(`manifest.datasets.${dataset} is missing`);
    if (!sameStringArray(DATASET_CONTRACT[dataset], details.primary_key)) {
      throw new Error(`${dataset} primary key differs from export contract`);
    }
    if (!Number.isSafeInteger(details.row_count) || details.row_count < 0) {
      throw new Error(`${dataset} row_count is invalid`);
    }
    if (!Number.isSafeInteger(details.bytes) || details.bytes < 0) {
      throw new Error(`${dataset} byte count is invalid`);
    }
    const filePath = safeChildPath(
      directory,
      details.file,
      `manifest.datasets.${dataset}.file`,
    );
    datasetPaths[dataset] = filePath;
    const fileStats = await stat(filePath);
    if (fileStats.size !== details.bytes) {
      throw new Error(`${dataset} byte count differs from manifest`);
    }
    if (
      (await sha256File(filePath)) !==
      requireHash(details.sha256, `${dataset}.sha256`)
    ) {
      throw new Error(`${dataset} hash differs from manifest`);
    }

    const keys = new Set<string>();
    const count = await forEachNdjsonRow(filePath, (row, _line, lineNumber) => {
      const label = `${dataset}.ndjson:${lineNumber}`;
      validateCommonRow(row, dataset, lineNumber, manifest);
      const primaryKey = JSON.stringify(
        DATASET_CONTRACT[dataset].map((field) => row[field]),
      );
      if (keys.has(primaryKey))
        throw new Error(`${label} has a duplicate primary key`);
      keys.add(primaryKey);

      switch (dataset) {
        case "recipes": {
          validateCurrentRecipe(row, label);
          recipeIds.add(Number(row.recipe_id));
          break;
        }
        case "ingredients": {
          validateCurrentIngredient(row, label);
          const ingredientId = Number(row.ingredient_id);
          ingredientIds.add(ingredientId);
          if (row.primary_product_id != null) {
            ingredientPrimaryProducts.push([
              ingredientId,
              Number(row.primary_product_id),
            ]);
          }
          break;
        }
        case "products": {
          validateCurrentProduct(row, label);
          productIngredients.set(
            Number(row.product_id),
            Number(row.ingredient_id),
          );
          break;
        }
        case "recipe_components": {
          requireHash(row.component_row_id, `${label}.component_row_id`);
          const recipeId = requirePositiveSafeInteger(
            row.recipe_id,
            `${label}.recipe_id`,
          );
          requireOptionalPositiveSafeInteger(row.line_id, `${label}.line_id`);
          requirePositiveSafeInteger(
            row.source_ordinal,
            `${label}.source_ordinal`,
          );
          requirePositiveSafeInteger(row.position, `${label}.position`);
          const componentId = requirePositiveSafeInteger(
            row.component_id,
            `${label}.component_id`,
          );
          const componentType = row.component_type;
          if (componentType !== "recipe" && componentType !== "ingredient") {
            throw new Error(`${label}.component_type is invalid`);
          }
          componentReferences.push([componentType, componentId, recipeId]);
          if (componentType === "recipe") {
            const children = recipeAdjacency.get(recipeId) ?? [];
            children.push(componentId);
            recipeAdjacency.set(recipeId, children);
          }
          break;
        }
        case "conversions": {
          requireHash(row.conversion_row_id, `${label}.conversion_row_id`);
          requireOptionalPositiveSafeInteger(
            row.equivalent_id,
            `${label}.equivalent_id`,
          );
          const ownerId = requirePositiveSafeInteger(
            row.owner_id,
            `${label}.owner_id`,
          );
          requirePositiveSafeInteger(
            row.source_ordinal,
            `${label}.source_ordinal`,
          );
          if (row.owner_type !== "recipe" && row.owner_type !== "ingredient") {
            throw new Error(`${label}.owner_type is invalid`);
          }
          requireDecimalOrNull(row.yield_percent, `${label}.yield_percent`);
          conversionReferences.push([row.owner_type, ownerId]);
          break;
        }
        case "recipe_price_history": {
          requireHash(row.history_row_id, `${label}.history_row_id`);
          validateHistoryDate(row, label);
          requirePositiveSafeInteger(
            row.source_ordinal,
            `${label}.source_ordinal`,
          );
          const recipeId = requirePositiveSafeInteger(
            row.recipe_id,
            `${label}.recipe_id`,
          );
          for (const field of [
            "sells_for_amount",
            "yield_cost_amount",
            "margin_food_cost_percent",
            "servings",
          ]) {
            requireDecimalOrNull(row[field], `${label}.${field}`);
          }
          recipeHistoryParents.push(recipeId);
          break;
        }
        case "ingredient_price_history": {
          requireHash(row.history_row_id, `${label}.history_row_id`);
          validateHistoryDate(row, label);
          requirePositiveSafeInteger(
            row.source_ordinal,
            `${label}.source_ordinal`,
          );
          const ingredientId = requirePositiveSafeInteger(
            row.ingredient_id,
            `${label}.ingredient_id`,
          );
          for (const field of [
            "sells_for_amount",
            "margin_food_cost_percent",
            "serving_cost_amount",
          ]) {
            requireDecimalOrNull(row[field], `${label}.${field}`);
          }
          ingredientHistoryParents.push(ingredientId);
          break;
        }
        case "product_price_history": {
          requireHash(row.history_row_id, `${label}.history_row_id`);
          validateHistoryDate(row, label);
          requirePositiveSafeInteger(
            row.source_ordinal,
            `${label}.source_ordinal`,
          );
          const ingredientId = requirePositiveSafeInteger(
            row.ingredient_id,
            `${label}.ingredient_id`,
          );
          const productId = requireOptionalPositiveSafeInteger(
            row.product_id,
            `${label}.product_id`,
          );
          const resolution = requiredText(
            row.product_resolution,
            `${label}.product_resolution`,
          );
          if (
            (resolution === "exact" && productId === null) ||
            (["ambiguous", "unmatched"].includes(resolution) &&
              productId !== null) ||
            !["exact", "ambiguous", "unmatched"].includes(resolution)
          ) {
            throw new Error(`${label} product resolution is inconsistent`);
          }
          requireDecimalOrNull(
            row.as_purchased_price_amount,
            `${label}.as_purchased_price_amount`,
          );
          requireDecimalOrNull(
            row.unit_price_amount,
            `${label}.unit_price_amount`,
          );
          productHistoryParents.push([ingredientId, productId, resolution]);
          break;
        }
      }
    });
    if (count !== details.row_count) {
      throw new Error(`${dataset} row count differs from manifest`);
    }
  }

  for (const [productId, ingredientId] of productIngredients) {
    if (!ingredientIds.has(ingredientId)) {
      throw new Error(
        `product ${productId} references missing ingredient ${ingredientId}`,
      );
    }
  }
  for (const [ingredientId, productId] of ingredientPrimaryProducts) {
    if (productIngredients.get(productId) !== ingredientId) {
      throw new Error(
        `ingredient ${ingredientId} primary product ${productId} is missing or belongs to another ingredient`,
      );
    }
  }
  for (const [type, componentId, recipeId] of componentReferences) {
    if (!recipeIds.has(recipeId)) {
      throw new Error(`component owner recipe ${recipeId} is missing`);
    }
    const exists =
      type === "recipe"
        ? recipeIds.has(componentId)
        : ingredientIds.has(componentId);
    if (!exists)
      throw new Error(`component references missing ${type} ${componentId}`);
  }
  for (const [type, ownerId] of conversionReferences) {
    const exists =
      type === "recipe" ? recipeIds.has(ownerId) : ingredientIds.has(ownerId);
    if (!exists)
      throw new Error(`conversion references missing ${type} ${ownerId}`);
  }
  for (const recipeId of recipeHistoryParents) {
    if (!recipeIds.has(recipeId))
      throw new Error(`recipe history parent ${recipeId} is missing`);
  }
  for (const ingredientId of ingredientHistoryParents) {
    if (!ingredientIds.has(ingredientId)) {
      throw new Error(`ingredient history parent ${ingredientId} is missing`);
    }
  }
  for (const [ingredientId, productId] of productHistoryParents) {
    if (!ingredientIds.has(ingredientId)) {
      throw new Error(`product history ingredient ${ingredientId} is missing`);
    }
    if (
      productId !== null &&
      productIngredients.get(productId) !== ingredientId
    ) {
      throw new Error(
        `product history product ${productId} is missing or belongs to another ingredient`,
      );
    }
  }
  detectRecipeCycle(recipeAdjacency);

  return {
    directory,
    manifest,
    manifestSha256,
    manifestPath,
    datasetPaths,
  };
}

const UPSERT_RECIPES_SQL = `
  INSERT INTO reciprofity.recipes (
    brand_key, recipe_id, name, recipe_type, category, categories, group_name,
    primary_category_id, primary_category_name, allergens_raw,
    source_created_date, source_updated_date, source_relayed_date,
    sells_for_amount, yield_cost_amount, portion_cost_amount, margin_fraction,
    plu_code_id, plu_code, scale_code, primary_location, locked,
    tied_to_active_production_order, tied_to_any_production_order,
    tied_to_in_production_production_order, description, notes, method,
    label_servings_raw, label_per_container_raw, label_serving_size_raw,
    label_serving_weight_raw, label_added_sugar_per_serving_raw,
    no_unit_conversion_count, too_many_units_count, pricing_history_available,
    source_list_row_sha256, source_record_sha256, source_show_path,
    source_edit_path, source_history_path, record_schema_version, source_run_id,
    history_run_id, source_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'recipe_id')::bigint, value->>'name',
    value->>'recipe_type', value->>'category',
    ARRAY(
      SELECT category_value
      FROM jsonb_array_elements_text(value->'categories')
        AS category_rows(category_value)
    ),
    value->>'group_name', NULLIF(value->>'primary_category_id', '')::bigint,
    value->>'primary_category_name', value->>'allergens_raw',
    NULLIF(value->>'created_date', '')::date,
    NULLIF(value->>'updated_date', '')::date,
    NULLIF(value->>'relayed_date', '')::date,
    NULLIF(value->>'sells_for_amount', '')::numeric,
    NULLIF(value->>'yield_cost_amount', '')::numeric,
    NULLIF(value->>'portion_cost_amount', '')::numeric,
    NULLIF(value->>'margin_fraction', '')::numeric,
    NULLIF(value->>'plu_code_id', '')::bigint, value->>'plu_code',
    value->>'scale_code',
    CASE WHEN jsonb_typeof(value->'primary_location') = 'null'
      THEN NULL ELSE value->'primary_location' END,
    (value->>'locked')::boolean,
    (value->>'tied_to_active_production_order')::boolean,
    (value->>'tied_to_any_production_order')::boolean,
    (value->>'tied_to_in_production_production_order')::boolean,
    value->>'description', value->>'notes', value->>'method',
    value->>'label_servings_raw', value->>'label_per_container_raw',
    value->>'label_serving_size_raw', value->>'label_serving_weight_raw',
    value->>'label_added_sugar_per_serving_raw',
    (value->>'no_unit_conversion_count')::integer,
    (value->>'too_many_units_count')::integer,
    (value->>'pricing_history_available')::boolean,
    value->>'source_list_row_sha256', value->>'source_record_sha256',
    value->>'source_show_path', value->>'source_edit_path',
    value->>'source_history_path', (value->>'record_schema_version')::integer,
    value->>'source_run_id', value->>'history_run_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, recipe_id) DO UPDATE SET
    name = EXCLUDED.name,
    recipe_type = EXCLUDED.recipe_type,
    category = EXCLUDED.category,
    categories = EXCLUDED.categories,
    group_name = EXCLUDED.group_name,
    primary_category_id = EXCLUDED.primary_category_id,
    primary_category_name = EXCLUDED.primary_category_name,
    allergens_raw = EXCLUDED.allergens_raw,
    source_created_date = EXCLUDED.source_created_date,
    source_updated_date = EXCLUDED.source_updated_date,
    source_relayed_date = EXCLUDED.source_relayed_date,
    sells_for_amount = EXCLUDED.sells_for_amount,
    yield_cost_amount = EXCLUDED.yield_cost_amount,
    portion_cost_amount = EXCLUDED.portion_cost_amount,
    margin_fraction = EXCLUDED.margin_fraction,
    plu_code_id = EXCLUDED.plu_code_id,
    plu_code = EXCLUDED.plu_code,
    scale_code = EXCLUDED.scale_code,
    primary_location = EXCLUDED.primary_location,
    locked = EXCLUDED.locked,
    tied_to_active_production_order = EXCLUDED.tied_to_active_production_order,
    tied_to_any_production_order = EXCLUDED.tied_to_any_production_order,
    tied_to_in_production_production_order = EXCLUDED.tied_to_in_production_production_order,
    description = EXCLUDED.description,
    notes = EXCLUDED.notes,
    method = EXCLUDED.method,
    label_servings_raw = EXCLUDED.label_servings_raw,
    label_per_container_raw = EXCLUDED.label_per_container_raw,
    label_serving_size_raw = EXCLUDED.label_serving_size_raw,
    label_serving_weight_raw = EXCLUDED.label_serving_weight_raw,
    label_added_sugar_per_serving_raw = EXCLUDED.label_added_sugar_per_serving_raw,
    no_unit_conversion_count = EXCLUDED.no_unit_conversion_count,
    too_many_units_count = EXCLUDED.too_many_units_count,
    pricing_history_available = EXCLUDED.pricing_history_available,
    source_list_row_sha256 = EXCLUDED.source_list_row_sha256,
    source_record_sha256 = EXCLUDED.source_record_sha256,
    source_show_path = EXCLUDED.source_show_path,
    source_edit_path = EXCLUDED.source_edit_path,
    source_history_path = EXCLUDED.source_history_path,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    source_snapshot_id = EXCLUDED.source_snapshot_id,
    last_seen_at = now(),
    retired_at = NULL
`;

const UPSERT_INGREDIENTS_SQL = `
  INSERT INTO reciprofity.ingredients (
    brand_key, ingredient_id, name, category, categories, group_id, group_name,
    primary_category_id, primary_category_name, allergen_ids, allergens_raw,
    source_created_date, source_updated_date, current_cost_amount,
    unit_cost_amount, unit_cost_unit, unit_cost_raw, selling_unit, vendor_name,
    item_code, plu_code, primary_product_id, primary_location,
    contains_transactions, added_sugar, sub_ingredients,
    pricing_history_available, source_list_row_sha256, source_record_sha256,
    source_show_path, source_edit_path, source_history_path,
    record_schema_version, source_run_id, history_run_id, source_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'ingredient_id')::bigint, value->>'name',
    value->>'category',
    ARRAY(
      SELECT category_value
      FROM jsonb_array_elements_text(value->'categories')
        AS category_rows(category_value)
    ),
    NULLIF(value->>'group_id', '')::bigint, value->>'group_name',
    NULLIF(value->>'primary_category_id', '')::bigint,
    value->>'primary_category_name',
    ARRAY(
      SELECT allergen_id_value::bigint
      FROM jsonb_array_elements_text(value->'allergen_ids')
        AS allergen_rows(allergen_id_value)
    ),
    value->>'allergens_raw', NULLIF(value->>'created_date', '')::date,
    NULLIF(value->>'updated_date', '')::date,
    NULLIF(value->>'current_cost_amount', '')::numeric,
    NULLIF(value->>'unit_cost_amount', '')::numeric,
    value->>'unit_cost_unit', value->>'unit_cost_raw', value->>'selling_unit',
    value->>'vendor_name', value->>'item_code', value->>'plu_code',
    NULLIF(value->>'primary_product_id', '')::bigint,
    CASE WHEN jsonb_typeof(value->'primary_location') = 'null'
      THEN NULL ELSE value->'primary_location' END,
    (value->>'contains_transactions')::boolean,
    (value->>'added_sugar')::boolean, value->>'sub_ingredients',
    (value->>'pricing_history_available')::boolean,
    value->>'source_list_row_sha256', value->>'source_record_sha256',
    value->>'source_show_path', value->>'source_edit_path',
    value->>'source_history_path', (value->>'record_schema_version')::integer,
    value->>'source_run_id', value->>'history_run_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, ingredient_id) DO UPDATE SET
    name = EXCLUDED.name,
    category = EXCLUDED.category,
    categories = EXCLUDED.categories,
    group_id = EXCLUDED.group_id,
    group_name = EXCLUDED.group_name,
    primary_category_id = EXCLUDED.primary_category_id,
    primary_category_name = EXCLUDED.primary_category_name,
    allergen_ids = EXCLUDED.allergen_ids,
    allergens_raw = EXCLUDED.allergens_raw,
    source_created_date = EXCLUDED.source_created_date,
    source_updated_date = EXCLUDED.source_updated_date,
    current_cost_amount = EXCLUDED.current_cost_amount,
    unit_cost_amount = EXCLUDED.unit_cost_amount,
    unit_cost_unit = EXCLUDED.unit_cost_unit,
    unit_cost_raw = EXCLUDED.unit_cost_raw,
    selling_unit = EXCLUDED.selling_unit,
    vendor_name = EXCLUDED.vendor_name,
    item_code = EXCLUDED.item_code,
    plu_code = EXCLUDED.plu_code,
    primary_product_id = EXCLUDED.primary_product_id,
    primary_location = EXCLUDED.primary_location,
    contains_transactions = EXCLUDED.contains_transactions,
    added_sugar = EXCLUDED.added_sugar,
    sub_ingredients = EXCLUDED.sub_ingredients,
    pricing_history_available = EXCLUDED.pricing_history_available,
    source_list_row_sha256 = EXCLUDED.source_list_row_sha256,
    source_record_sha256 = EXCLUDED.source_record_sha256,
    source_show_path = EXCLUDED.source_show_path,
    source_edit_path = EXCLUDED.source_edit_path,
    source_history_path = EXCLUDED.source_history_path,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    source_snapshot_id = EXCLUDED.source_snapshot_id,
    last_seen_at = now(),
    retired_at = NULL
`;

const UPSERT_PRODUCTS_SQL = `
  INSERT INTO reciprofity.products (
    brand_key, product_id, ingredient_id, name, source_name_raw, vendor_id,
    vendor_name, item_code, used_in_recipe, preferred, broken_case,
    units_per_pack, units_per_pack_raw, unit_raw, unit_description,
    pack_description, as_purchased_price_amount, as_purchased_price_raw,
    locations, location_options, location_response_captured,
    source_record_sha256, record_schema_version, source_run_id, history_run_id,
    source_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'product_id')::bigint,
    (value->>'ingredient_id')::bigint, value->>'name',
    value->>'source_name_raw', NULLIF(value->>'vendor_id', '')::bigint,
    value->>'vendor_name', value->>'item_code',
    (value->>'used_in_recipe')::boolean, (value->>'preferred')::boolean,
    (value->>'broken_case')::boolean,
    NULLIF(value->>'units_per_pack', '')::numeric,
    value->>'units_per_pack_raw', value->>'unit_raw',
    value->>'unit_description', value->>'pack_description',
    NULLIF(value->>'as_purchased_price_amount', '')::numeric,
    value->>'as_purchased_price_raw', value->'locations',
    value->'location_options', (value->>'location_response_captured')::boolean,
    value->>'source_record_sha256', (value->>'record_schema_version')::integer,
    value->>'source_run_id', value->>'history_run_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, product_id) DO UPDATE SET
    ingredient_id = EXCLUDED.ingredient_id,
    name = EXCLUDED.name,
    source_name_raw = EXCLUDED.source_name_raw,
    vendor_id = EXCLUDED.vendor_id,
    vendor_name = EXCLUDED.vendor_name,
    item_code = EXCLUDED.item_code,
    used_in_recipe = EXCLUDED.used_in_recipe,
    preferred = EXCLUDED.preferred,
    broken_case = EXCLUDED.broken_case,
    units_per_pack = EXCLUDED.units_per_pack,
    units_per_pack_raw = EXCLUDED.units_per_pack_raw,
    unit_raw = EXCLUDED.unit_raw,
    unit_description = EXCLUDED.unit_description,
    pack_description = EXCLUDED.pack_description,
    as_purchased_price_amount = EXCLUDED.as_purchased_price_amount,
    as_purchased_price_raw = EXCLUDED.as_purchased_price_raw,
    locations = EXCLUDED.locations,
    location_options = EXCLUDED.location_options,
    location_response_captured = EXCLUDED.location_response_captured,
    source_record_sha256 = EXCLUDED.source_record_sha256,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    source_snapshot_id = EXCLUDED.source_snapshot_id,
    last_seen_at = now(),
    retired_at = NULL
`;

const INSERT_COMPONENTS_SQL = `
  INSERT INTO reciprofity.recipe_components (
    brand_key, component_row_id, recipe_id, line_id, source_ordinal, position,
    component_type, component_recipe_id, component_ingredient_id,
    component_name, source_component_name, amount_raw, prep,
    record_schema_version, source_run_id, history_run_id, source_snapshot_id
  )
  SELECT
    value->>'brand_key', value->>'component_row_id',
    (value->>'recipe_id')::bigint, NULLIF(value->>'line_id', '')::bigint,
    (value->>'source_ordinal')::integer, (value->>'position')::integer,
    value->>'component_type',
    CASE WHEN value->>'component_type' = 'recipe'
      THEN (value->>'component_id')::bigint ELSE NULL END,
    CASE WHEN value->>'component_type' = 'ingredient'
      THEN (value->>'component_id')::bigint ELSE NULL END,
    value->>'component_name', value->>'source_component_name',
    value->>'amount_raw', value->>'prep',
    (value->>'record_schema_version')::integer, value->>'source_run_id',
    value->>'history_run_id', value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
`;

const INSERT_CONVERSIONS_SQL = `
  INSERT INTO reciprofity.unit_conversions (
    brand_key, conversion_row_id, owner_type, owner_id, recipe_id,
    ingredient_id, equivalent_id, source_ordinal, unprepped_unit_raw,
    prepped_unit_raw, yield_percent, prep, record_schema_version,
    source_run_id, history_run_id, source_snapshot_id
  )
  SELECT
    value->>'brand_key', value->>'conversion_row_id', value->>'owner_type',
    (value->>'owner_id')::bigint,
    CASE WHEN value->>'owner_type' = 'recipe'
      THEN (value->>'owner_id')::bigint ELSE NULL END,
    CASE WHEN value->>'owner_type' = 'ingredient'
      THEN (value->>'owner_id')::bigint ELSE NULL END,
    NULLIF(value->>'equivalent_id', '')::bigint,
    (value->>'source_ordinal')::integer, value->>'unprepped_unit_raw',
    value->>'prepped_unit_raw', NULLIF(value->>'yield_percent', '')::numeric,
    value->>'prep', (value->>'record_schema_version')::integer,
    value->>'source_run_id', value->>'history_run_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
`;

const UPSERT_RECIPE_HISTORY_SQL = `
  INSERT INTO reciprofity.recipe_price_history (
    brand_key, recipe_id, history_row_id, source_ordinal, effective_date,
    date_missing, description, sells_for_amount, sells_for_raw,
    yield_cost_amount, yield_cost_raw, margin_food_cost_percent,
    margin_food_cost_raw, servings, servings_raw, source_date_raw,
    record_schema_version, source_run_id, history_run_id,
    first_seen_snapshot_id, last_seen_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'recipe_id')::bigint,
    value->>'history_row_id', (value->>'source_ordinal')::integer,
    NULLIF(value->>'effective_date', '')::date,
    (value->>'date_missing')::boolean, value->>'description',
    NULLIF(value->>'sells_for_amount', '')::numeric,
    value->>'sells_for_raw', NULLIF(value->>'yield_cost_amount', '')::numeric,
    value->>'yield_cost_raw',
    NULLIF(value->>'margin_food_cost_percent', '')::numeric,
    value->>'margin_food_cost_raw', NULLIF(value->>'servings', '')::numeric,
    value->>'servings_raw', value->>'source_date_raw',
    (value->>'record_schema_version')::integer, value->>'source_run_id',
    value->>'history_run_id', value->>'source_snapshot_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, recipe_id, history_row_id) DO UPDATE SET
    source_ordinal = EXCLUDED.source_ordinal,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    last_seen_snapshot_id = EXCLUDED.last_seen_snapshot_id,
    last_seen_at = now()
`;

const UPSERT_INGREDIENT_HISTORY_SQL = `
  INSERT INTO reciprofity.ingredient_price_history (
    brand_key, ingredient_id, history_row_id, source_ordinal, effective_date,
    date_missing, description, sells_for_amount, sells_for_raw,
    margin_food_cost_percent, margin_food_cost_raw, selling_unit,
    serving_cost_amount, serving_cost_raw, source_date_raw,
    record_schema_version, source_run_id, history_run_id,
    first_seen_snapshot_id, last_seen_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'ingredient_id')::bigint,
    value->>'history_row_id', (value->>'source_ordinal')::integer,
    NULLIF(value->>'effective_date', '')::date,
    (value->>'date_missing')::boolean, value->>'description',
    NULLIF(value->>'sells_for_amount', '')::numeric,
    value->>'sells_for_raw',
    NULLIF(value->>'margin_food_cost_percent', '')::numeric,
    value->>'margin_food_cost_raw', value->>'selling_unit',
    NULLIF(value->>'serving_cost_amount', '')::numeric,
    value->>'serving_cost_raw', value->>'source_date_raw',
    (value->>'record_schema_version')::integer, value->>'source_run_id',
    value->>'history_run_id', value->>'source_snapshot_id',
    value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, ingredient_id, history_row_id) DO UPDATE SET
    source_ordinal = EXCLUDED.source_ordinal,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    last_seen_snapshot_id = EXCLUDED.last_seen_snapshot_id,
    last_seen_at = now()
`;

const UPSERT_PRODUCT_HISTORY_SQL = `
  INSERT INTO reciprofity.product_price_history (
    brand_key, ingredient_id, product_id, history_row_id, product_resolution,
    source_ordinal, effective_date, date_missing, description, item_code,
    product_name, vendor_name, as_purchased_price_amount,
    as_purchased_price_unit, as_purchased_price_raw, unit_price_amount,
    unit_price_unit, unit_price_raw, source_date_raw, record_schema_version,
    source_run_id, history_run_id, first_seen_snapshot_id,
    last_seen_snapshot_id
  )
  SELECT
    value->>'brand_key', (value->>'ingredient_id')::bigint,
    NULLIF(value->>'product_id', '')::bigint, value->>'history_row_id',
    value->>'product_resolution', (value->>'source_ordinal')::integer,
    NULLIF(value->>'effective_date', '')::date,
    (value->>'date_missing')::boolean, value->>'description',
    value->>'item_code', value->>'product_name', value->>'vendor_name',
    NULLIF(value->>'as_purchased_price_amount', '')::numeric,
    value->>'as_purchased_price_unit', value->>'as_purchased_price_raw',
    NULLIF(value->>'unit_price_amount', '')::numeric,
    value->>'unit_price_unit', value->>'unit_price_raw',
    value->>'source_date_raw', (value->>'record_schema_version')::integer,
    value->>'source_run_id', value->>'history_run_id',
    value->>'source_snapshot_id', value->>'source_snapshot_id'
  FROM jsonb_array_elements($1::jsonb) AS batch(value)
  ON CONFLICT (brand_key, ingredient_id, history_row_id) DO UPDATE SET
    product_id = EXCLUDED.product_id,
    product_resolution = EXCLUDED.product_resolution,
    source_ordinal = EXCLUDED.source_ordinal,
    record_schema_version = EXCLUDED.record_schema_version,
    source_run_id = EXCLUDED.source_run_id,
    history_run_id = EXCLUDED.history_run_id,
    last_seen_snapshot_id = EXCLUDED.last_seen_snapshot_id,
    last_seen_at = now()
`;

const DATASET_LOAD_SQL: Record<DatasetName, string> = {
  recipes: UPSERT_RECIPES_SQL,
  ingredients: UPSERT_INGREDIENTS_SQL,
  products: UPSERT_PRODUCTS_SQL,
  recipe_components: INSERT_COMPONENTS_SQL,
  conversions: INSERT_CONVERSIONS_SQL,
  recipe_price_history: UPSERT_RECIPE_HISTORY_SQL,
  ingredient_price_history: UPSERT_INGREDIENT_HISTORY_SQL,
  product_price_history: UPSERT_PRODUCT_HISTORY_SQL,
};

const LOAD_ORDER: DatasetName[] = [
  "recipes",
  "ingredients",
  "products",
  "recipe_components",
  "conversions",
  "recipe_price_history",
  "ingredient_price_history",
  "product_price_history",
];

async function loadDatasetInBatches(
  client: PoolClient,
  dataset: DatasetName,
  filePath: string,
): Promise<number> {
  let batch: JsonObject[] = [];
  let affectedRows = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const result = await client.query(DATASET_LOAD_SQL[dataset], [
      JSON.stringify(batch),
    ]);
    if (result.rowCount !== batch.length) {
      throw new Error(
        `${dataset} database write affected ${String(result.rowCount)} rows for a ${batch.length}-row batch`,
      );
    }
    affectedRows += batch.length;
    batch = [];
  };

  await forEachNdjsonRow(filePath, async (row, line) => {
    if (
      dataset === "recipes" ||
      dataset === "ingredients" ||
      dataset === "products"
    ) {
      row.source_record_sha256 = sha256Text(line);
    }
    batch.push(row);
    if (batch.length >= BATCH_SIZE) await flush();
  });
  await flush();
  return affectedRows;
}

async function beginImportRun(
  client: PoolClient,
  snapshot: InspectedSnapshot,
): Promise<{ decision: ExistingRunDecision; existingStatus: string | null }> {
  const { manifest, manifestSha256 } = snapshot;
  await client.query("BEGIN");
  try {
    const brand = await client.query(
      "SELECT 1 FROM public.brands WHERE brand_key = $1",
      [manifest.brand_key],
    );
    if (brand.rowCount !== 1) {
      throw new Error(
        `brand ${manifest.brand_key} does not exist in public.brands`,
      );
    }

    const result = await client.query<ExistingImportRun>(
      `
        SELECT manifest_sha256, status
        FROM reciprofity.import_runs
        WHERE brand_key = $1 AND source_snapshot_id = $2
        FOR UPDATE
      `,
      [manifest.brand_key, manifest.snapshot_id],
    );
    const decision = decideExistingRun(result.rows[0] ?? null, manifestSha256);
    if (decision === "noop") {
      await client.query("COMMIT");
      return { decision, existingStatus: result.rows[0]?.status ?? null };
    }

    const history = manifest.source.history ?? {};
    await client.query(
      `
        INSERT INTO reciprofity.import_runs (
          brand_key, source_snapshot_id, source_run_id, history_run_id,
          export_schema_version, catalog_schema_version, catalog_sha256,
          manifest_sha256, manifest, status, source_generated_at,
          source_completed_at, history_completed_at, started_at, finished_at,
          error_text, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'loading',
          $10::timestamptz, $11::timestamptz, $12::timestamptz,
          now(), NULL, NULL, now()
        )
        ON CONFLICT (brand_key, source_snapshot_id) DO UPDATE SET
          source_run_id = EXCLUDED.source_run_id,
          history_run_id = EXCLUDED.history_run_id,
          export_schema_version = EXCLUDED.export_schema_version,
          catalog_schema_version = EXCLUDED.catalog_schema_version,
          catalog_sha256 = EXCLUDED.catalog_sha256,
          manifest = EXCLUDED.manifest,
          status = 'loading',
          source_generated_at = EXCLUDED.source_generated_at,
          source_completed_at = EXCLUDED.source_completed_at,
          history_completed_at = EXCLUDED.history_completed_at,
          started_at = now(),
          finished_at = NULL,
          error_text = NULL,
          updated_at = now()
      `,
      [
        manifest.brand_key,
        manifest.snapshot_id,
        manifest.source.run_id,
        history.run_id ?? null,
        manifest.export_schema_version,
        manifest.catalog.catalog_schema_version,
        manifest.catalog.sha256,
        manifestSha256,
        JSON.stringify(manifest),
        manifest.catalog.generated_at ?? null,
        manifest.source.completed_at,
        history.completed_at ?? null,
      ],
    );
    await client.query("COMMIT");
    return { decision, existingStatus: result.rows[0]?.status ?? null };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function reconcileLoadedSnapshot(
  client: PoolClient,
  snapshot: InspectedSnapshot,
): Promise<void> {
  const { manifest } = snapshot;
  const expected: Record<DatasetName, number> = Object.fromEntries(
    LOAD_ORDER.map((dataset) => [
      dataset,
      manifest.datasets[dataset].row_count,
    ]),
  ) as Record<DatasetName, number>;

  const result = await client.query<{
    dataset: DatasetName;
    row_count: number;
  }>(
    `
      SELECT 'recipes'::text AS dataset, count(*)::integer AS row_count
      FROM reciprofity.recipes
      WHERE brand_key = $1 AND source_snapshot_id = $2 AND retired_at IS NULL
      UNION ALL
      SELECT 'ingredients', count(*)::integer
      FROM reciprofity.ingredients
      WHERE brand_key = $1 AND source_snapshot_id = $2 AND retired_at IS NULL
      UNION ALL
      SELECT 'products', count(*)::integer
      FROM reciprofity.products
      WHERE brand_key = $1 AND source_snapshot_id = $2 AND retired_at IS NULL
      UNION ALL
      SELECT 'recipe_components', count(*)::integer
      FROM reciprofity.recipe_components
      WHERE brand_key = $1 AND source_snapshot_id = $2
      UNION ALL
      SELECT 'conversions', count(*)::integer
      FROM reciprofity.unit_conversions
      WHERE brand_key = $1 AND source_snapshot_id = $2
      UNION ALL
      SELECT 'recipe_price_history', count(*)::integer
      FROM reciprofity.recipe_price_history
      WHERE brand_key = $1 AND last_seen_snapshot_id = $2
      UNION ALL
      SELECT 'ingredient_price_history', count(*)::integer
      FROM reciprofity.ingredient_price_history
      WHERE brand_key = $1 AND last_seen_snapshot_id = $2
      UNION ALL
      SELECT 'product_price_history', count(*)::integer
      FROM reciprofity.product_price_history
      WHERE brand_key = $1 AND last_seen_snapshot_id = $2
    `,
    [manifest.brand_key, manifest.snapshot_id],
  );
  for (const row of result.rows) {
    if (row.row_count !== expected[row.dataset]) {
      throw new Error(
        `${row.dataset} reconciliation failed: expected ${expected[row.dataset]}, found ${row.row_count}`,
      );
    }
  }
  if (result.rows.length !== LOAD_ORDER.length) {
    throw new Error("database reconciliation did not return every dataset");
  }
}

async function markImportFailed(
  client: PoolClient,
  snapshot: InspectedSnapshot,
  error: unknown,
): Promise<void> {
  const detail = (error instanceof Error ? error.message : String(error)).slice(
    0,
    4000,
  );
  await client.query(
    `
      UPDATE reciprofity.import_runs
      SET status = 'failed', finished_at = now(), error_text = $3,
          updated_at = now()
      WHERE brand_key = $1 AND source_snapshot_id = $2
        AND status = 'loading'
    `,
    [snapshot.manifest.brand_key, snapshot.manifest.snapshot_id, detail],
  );
}

export async function importSnapshotIntoDatabase(
  pool: Pool,
  snapshot: InspectedSnapshot,
): Promise<ExistingRunDecision> {
  const client = await pool.connect();
  const lockName = `reciprofity:${snapshot.manifest.brand_key}`;
  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [lockName]);
    lockAcquired = true;
    const begin = await beginImportRun(client, snapshot);
    if (begin.decision === "noop") {
      if (
        begin.existingStatus === "active" ||
        begin.existingStatus === "validated"
      ) {
        await reconcileLoadedSnapshot(client, snapshot);
      }
      return begin.decision;
    }

    try {
      await client.query("BEGIN");
      await client.query("SET CONSTRAINTS ALL DEFERRED");

      await client.query(
        "DELETE FROM reciprofity.recipe_components WHERE brand_key = $1",
        [snapshot.manifest.brand_key],
      );
      await client.query(
        "DELETE FROM reciprofity.unit_conversions WHERE brand_key = $1",
        [snapshot.manifest.brand_key],
      );

      for (const dataset of LOAD_ORDER) {
        const loaded = await loadDatasetInBatches(
          client,
          dataset,
          snapshot.datasetPaths[dataset],
        );
        const expected = snapshot.manifest.datasets[dataset].row_count;
        if (loaded !== expected) {
          throw new Error(
            `${dataset} load expected ${expected} rows, wrote ${loaded}`,
          );
        }
      }

      for (const table of ["recipes", "ingredients", "products"] as const) {
        await client.query(
          `
            UPDATE reciprofity.${table}
            SET retired_at = COALESCE(retired_at, now())
            WHERE brand_key = $1
              AND source_snapshot_id <> $2
              AND retired_at IS NULL
          `,
          [snapshot.manifest.brand_key, snapshot.manifest.snapshot_id],
        );
      }

      await reconcileLoadedSnapshot(client, snapshot);
      await client.query(
        `
          UPDATE reciprofity.import_runs
          SET status = 'superseded', updated_at = now()
          WHERE brand_key = $1 AND status = 'active'
            AND source_snapshot_id <> $2
        `,
        [snapshot.manifest.brand_key, snapshot.manifest.snapshot_id],
      );
      const activated = await client.query(
        `
          UPDATE reciprofity.import_runs
          SET status = 'active', finished_at = now(), error_text = NULL,
              updated_at = now()
          WHERE brand_key = $1 AND source_snapshot_id = $2
            AND status = 'loading'
        `,
        [snapshot.manifest.brand_key, snapshot.manifest.snapshot_id],
      );
      if (activated.rowCount !== 1) {
        throw new Error("could not activate the loaded Reciprofity snapshot");
      }
      await client.query("COMMIT");
      return "load";
    } catch (error) {
      await client.query("ROLLBACK");
      await markImportFailed(client, snapshot, error).catch((statusError) => {
        console.error(
          "[reciprofity:import] could not persist failed status:",
          statusError instanceof Error
            ? statusError.message
            : String(statusError),
        );
      });
      throw error;
    }
  } finally {
    if (lockAcquired) {
      await client
        .query("SELECT pg_advisory_unlock(hashtext($1))", [lockName])
        .catch(() => undefined);
    }
    client.release();
  }
}

type CliOptions = {
  snapshotDirectory: string;
  dryRun: boolean;
  allowProduction: boolean;
};

function parseCliOptions(argv: string[]): CliOptions {
  let snapshotDirectory = "";
  let dryRun = false;
  let allowProduction = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dry-run") {
      dryRun = true;
    } else if (argument === "--allow-production") {
      allowProduction = true;
    } else if (argument === "--snapshot-dir") {
      snapshotDirectory = argv[index + 1] ?? "";
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (!snapshotDirectory) {
    throw new Error("--snapshot-dir is required");
  }
  return { snapshotDirectory, dryRun, allowProduction };
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  const snapshot = await inspectSnapshot(options.snapshotDirectory);
  const counts = Object.fromEntries(
    LOAD_ORDER.map((dataset) => [
      dataset,
      snapshot.manifest.datasets[dataset].row_count,
    ]),
  );
  if (options.dryRun) {
    console.log(
      JSON.stringify(
        {
          status: "validated",
          brandKey: snapshot.manifest.brand_key,
          snapshotId: snapshot.manifest.snapshot_id,
          manifestSha256: snapshot.manifestSha256,
          counts,
        },
        null,
        2,
      ),
    );
    return;
  }

  loadEnvironment();
  assertReciprofityImportEnvironment(process.env, options.allowProduction);
  const { pool } = await import("../config/db");
  try {
    const result = await importSnapshotIntoDatabase(pool, snapshot);
    console.log(
      JSON.stringify(
        {
          status: result === "noop" ? "already_loaded" : "loaded",
          brandKey: snapshot.manifest.brand_key,
          snapshotId: snapshot.manifest.snapshot_id,
          manifestSha256: snapshot.manifestSha256,
          counts,
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      "[reciprofity:import] failed:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  });
}
