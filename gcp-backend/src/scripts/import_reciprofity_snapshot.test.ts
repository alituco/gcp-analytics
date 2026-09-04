import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertReciprofityImportEnvironment,
  DATASET_CONTRACT,
  decideExistingRun,
  inspectSnapshot,
  type DatasetName,
} from "./import_reciprofity_snapshot";

const SOURCE_RUN_ID = "full-test";
const HISTORY_RUN_ID = "history-test";
const SNAPSHOT_ID = `${SOURCE_RUN_ID}--${HISTORY_RUN_ID}`;
const ROW_HASH = "a".repeat(64);

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function common(overrides: Record<string, unknown> = {}) {
  return {
    brand_key: "dunn_brothers",
    source_snapshot_id: SNAPSHOT_ID,
    source_run_id: SOURCE_RUN_ID,
    history_run_id: HISTORY_RUN_ID,
    record_schema_version: 1,
    ...overrides,
  };
}

async function createSnapshotFixture(options?: {
  recipeSourceRunId?: string;
}): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "reciprofity-import-test-"),
  );
  await mkdir(directory, { recursive: true });
  const datasets: Record<DatasetName, Record<string, unknown>[]> = {
    recipes: [
      common({
        source_run_id: options?.recipeSourceRunId ?? SOURCE_RUN_ID,
        recipe_id: 10,
        name: "Test Latte",
        categories: [],
        created_date: "2020-01-01",
        updated_date: "2026-01-01",
        relayed_date: null,
        sells_for_amount: "4.50",
        yield_cost_amount: "1.123456789",
        portion_cost_amount: "1.123456789012345678",
        margin_fraction: "0.25",
        locked: false,
        tied_to_active_production_order: false,
        tied_to_any_production_order: false,
        tied_to_in_production_production_order: false,
        pricing_history_available: true,
        no_unit_conversion_count: 0,
        too_many_units_count: 0,
        source_list_row_sha256: ROW_HASH,
        source_show_path: "responses/recipes/10/show.body.gz",
        source_edit_path: "responses/recipes/10/edit.body.gz",
      }),
    ],
    ingredients: [
      common({
        ingredient_id: 20,
        name: "Milk",
        categories: [],
        allergen_ids: [],
        created_date: "2020-01-01",
        updated_date: "2026-01-01",
        current_cost_amount: "20.50",
        unit_cost_amount: "2.05",
        primary_product_id: 30,
        contains_transactions: false,
        added_sugar: false,
        pricing_history_available: true,
        source_list_row_sha256: ROW_HASH,
        source_show_path: "responses/ingredients/20/show.body.gz",
        source_edit_path: "responses/ingredients/20/edit.body.gz",
      }),
    ],
    products: [
      common({
        product_id: 30,
        ingredient_id: 20,
        vendor_id: 40,
        units_per_pack: "4",
        as_purchased_price_amount: "20.50",
        locations: [],
        location_options: [],
        used_in_recipe: true,
        preferred: true,
        broken_case: false,
        location_response_captured: true,
      }),
    ],
    recipe_components: [
      common({
        component_row_id: ROW_HASH,
        recipe_id: 10,
        line_id: 50,
        source_ordinal: 1,
        position: 1,
        component_id: 20,
        component_type: "ingredient",
      }),
    ],
    conversions: [],
    recipe_price_history: [
      common({
        history_row_id: ROW_HASH,
        recipe_id: 10,
        source_ordinal: 1,
        effective_date: "2026-01-01",
        date_missing: false,
        sells_for_amount: "4.50",
        yield_cost_amount: "1.12",
        margin_food_cost_percent: "24.89",
        servings: "1",
      }),
    ],
    ingredient_price_history: [],
    product_price_history: [],
  };

  const datasetManifest: Record<string, unknown> = {};
  for (const dataset of Object.keys(DATASET_CONTRACT) as DatasetName[]) {
    const content = datasets[dataset]
      .map((row) => JSON.stringify(row))
      .map((line) => `${line}\n`)
      .join("");
    const file = `${dataset}.ndjson`;
    await writeFile(path.join(directory, file), content, "utf8");
    datasetManifest[dataset] = {
      file,
      row_count: datasets[dataset].length,
      bytes: Buffer.byteLength(content),
      sha256: sha256(content),
      primary_key: [...DATASET_CONTRACT[dataset]],
    };
  }

  const catalog = '{"schema_version":1}\n';
  await writeFile(path.join(directory, "source_catalog.json"), catalog, "utf8");
  const manifest = {
    export_schema_version: 1,
    snapshot_id: SNAPSHOT_ID,
    brand_key: "dunn_brothers",
    source: {
      run_id: SOURCE_RUN_ID,
      completed_at: "2026-08-22T00:00:00Z",
      stable_snapshot: true,
      history: {
        run_id: HISTORY_RUN_ID,
        completed_at: "2026-08-24T00:00:00Z",
      },
    },
    catalog: {
      file: "source_catalog.json",
      bytes: Buffer.byteLength(catalog),
      sha256: sha256(catalog),
      catalog_schema_version: 1,
      generated_at: "2026-08-24T00:00:00Z",
    },
    datasets: datasetManifest,
    validation: { valid: true, errors: [] },
  };
  await writeFile(
    path.join(directory, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return directory;
}

test("inspects a complete snapshot without touching a database", async (context) => {
  const directory = await createSnapshotFixture();
  context.after(() => rm(directory, { recursive: true, force: true }));
  const result = await inspectSnapshot(directory);
  assert.equal(result.manifest.snapshot_id, SNAPSHOT_ID);
  assert.equal(result.manifest.datasets.recipes.row_count, 1);
  assert.match(result.manifestSha256, /^[0-9a-f]{64}$/);
});

test("rejects a dataset changed after the manifest was generated", async (context) => {
  const directory = await createSnapshotFixture();
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "recipes.ndjson"), "{}\n", "utf8");
  await assert.rejects(
    inspectSnapshot(directory),
    /recipes byte count differs from manifest|recipes hash differs from manifest/,
  );
});

test("rejects row lineage that differs from the manifest", async (context) => {
  const directory = await createSnapshotFixture({
    recipeSourceRunId: "wrong-run",
  });
  context.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(
    inspectSnapshot(directory),
    /source_run_id differs from manifest/,
  );
});

test("import guard requires explicit and unmistakable production authorization", () => {
  assert.doesNotThrow(() =>
    assertReciprofityImportEnvironment({
      APP_ENV: "staging",
      APP_PRODUCTION: "false",
    }),
  );
  assert.throws(
    () =>
      assertReciprofityImportEnvironment({
        APP_ENV: "production",
        RECIPROFITY_ALLOW_PRODUCTION_IMPORT: "true",
      }),
    /--allow-production/,
  );
  assert.throws(
    () => assertReciprofityImportEnvironment({ APP_ENV: "production" }, true),
    /RECIPROFITY_ALLOW_PRODUCTION_IMPORT must be true/,
  );
  assert.doesNotThrow(() =>
    assertReciprofityImportEnvironment(
      {
        APP_ENV: "production",
        APP_PRODUCTION: "false",
        RECIPROFITY_ALLOW_PRODUCTION_IMPORT: "true",
      },
      true,
    ),
  );
  assert.throws(
    () =>
      assertReciprofityImportEnvironment({
        APP_ENV: "staging",
        APP_PRODUCTION: "true",
      }),
    /APP_PRODUCTION must be false/,
  );
  assert.throws(
    () =>
      assertReciprofityImportEnvironment(
        { APP_ENV: "staging", APP_PRODUCTION: "false" },
        true,
      ),
    /cannot be used with APP_ENV=staging/,
  );
  assert.throws(
    () => assertReciprofityImportEnvironment({ APP_ENV: "development" }),
    /require APP_ENV=staging/,
  );
});

test("an exact completed rerun is a no-op and a hash conflict fails", () => {
  const hash = "b".repeat(64);
  assert.equal(decideExistingRun(null, hash), "load");
  assert.equal(
    decideExistingRun({ manifest_sha256: hash, status: "active" }, hash),
    "noop",
  );
  assert.equal(
    decideExistingRun({ manifest_sha256: hash, status: "failed" }, hash),
    "load",
  );
  assert.throws(
    () =>
      decideExistingRun(
        { manifest_sha256: "c".repeat(64), status: "active" },
        hash,
      ),
    /different manifest hash/,
  );
});

test("product-history conflicts can improve derived product resolution", () => {
  const source = readFileSync(__filename.replace(/\.test\.ts$/, ".ts"), "utf8");
  assert.match(
    source,
    /ON CONFLICT \(brand_key, ingredient_id, history_row_id\) DO UPDATE SET\s+product_id = EXCLUDED\.product_id,\s+product_resolution = EXCLUDED\.product_resolution/,
  );
});
