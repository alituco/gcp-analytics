import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import ExcelJS from "exceljs";
import type { Pool } from "pg";

import {
  assertCatalogImportEnvironment,
  catalogId,
  importCatalog,
  validateCatalog,
} from "./importCatalog";
import { readDunnCatalog, readMooyahCatalog } from "./importSources";
import type { CatalogSnapshot } from "./importTypes";

const environment = {
  APP_ENV: "staging",
  PGHOST: "child.invalid",
  PGDATABASE: "child",
  PGUSER: "test",
  PGPASSWORD: "test",
};

function fixture(): CatalogSnapshot {
  return {
    brandKey: "mooyah",
    sourceSystem: "mooyah_workbook",
    sourceFiles: [{ filename: "fixture.xlsx", sha256: "a".repeat(64) }],
    recipes: [
      {
        externalId: "1",
        name: "Menu",
        kind: "menu",
        category: null,
        description: null,
        sourceData: {},
      },
      {
        externalId: "2",
        name: "Prep",
        kind: "prep",
        category: null,
        description: null,
        sourceData: {},
      },
    ],
    ingredients: [
      {
        externalId: "1",
        name: "Ingredient",
        category: null,
        baseUnit: "oz",
        sourceData: {},
      },
    ],
    components: [
      {
        externalId: "row:2",
        recipeExternalId: "1",
        position: 1,
        sourceOrdinal: 1,
        targetKind: "recipe",
        targetExternalId: "2",
        quantity: "0.25",
        quantityRaw: "0.25",
        unitRaw: "BATCH",
        sourceData: {},
      },
      {
        externalId: "row:3",
        recipeExternalId: "2",
        position: 1,
        sourceOrdinal: 1,
        targetKind: "ingredient",
        targetExternalId: "1",
        quantity: "35.270000000000003",
        quantityRaw: "35.270000000000003",
        unitRaw: "oz",
        sourceData: {},
      },
    ],
    metadata: { definitionOnly: true },
  };
}

test("stable brand/source/type identities survive new import content", () => {
  assert.equal(
    catalogId("mooyah", "workbook", "recipe", "1"),
    catalogId("mooyah", "workbook", "recipe", "1"),
  );
  assert.notEqual(
    catalogId("mooyah", "workbook", "recipe", "1"),
    catalogId("dunn_brothers", "workbook", "recipe", "1"),
  );
  assert.notEqual(
    catalogId("mooyah", "workbook", "recipe", "1"),
    catalogId("mooyah", "workbook", "ingredient", "1"),
  );
  const changed = fixture();
  changed.recipes[0]!.name = "New name";
  assert.notEqual(
    validateCatalog(fixture()).importId,
    validateCatalog(changed).importId,
  );
});

test("missing references, conflicting IDs and nested cycles fail preflight", () => {
  const missing = fixture();
  missing.components[0]!.targetExternalId = "missing";
  assert.throws(() => validateCatalog(missing), /Missing recipe/);
  const duplicate = fixture();
  duplicate.recipes.push({ ...duplicate.recipes[0]!, kind: "prep" });
  assert.throws(
    () => validateCatalog(duplicate),
    /Duplicate source entity recipe:1/,
  );
  const cycle = fixture();
  cycle.components[1]!.targetKind = "recipe";
  cycle.components[1]!.targetExternalId = "1";
  assert.throws(() => validateCatalog(cycle), /Recipe cycle/);
});

test("write guard rejects non-staging and production-enabled targets", () => {
  assert.throws(
    () =>
      assertCatalogImportEnvironment({ ...environment, APP_ENV: "production" }),
    /explicit APP_ENV/,
  );
  assert.throws(
    () =>
      assertCatalogImportEnvironment({
        ...environment,
        APP_PRODUCTION: "true",
      }),
    /APP_PRODUCTION/,
  );
  assert.doesNotThrow(() => assertCatalogImportEnvironment(environment));
});

test("invalid catalogs fail before a database connection is acquired", async () => {
  const snapshot = fixture();
  snapshot.ingredients = [];
  const pool = {
    connect: async () => {
      throw new Error("must not connect");
    },
  };
  await assert.rejects(
    importCatalog(pool as never, snapshot, environment),
    /Missing ingredient/,
  );
});

test("atomic load preserves raw numerics, typed references, snapshots and source scope", async () => {
  const writes: { sql: string; values: unknown[] }[] = [];
  const counts = [
    { entity_kind: "recipe", count: 2 },
    { entity_kind: "ingredient", count: 1 },
    { entity_kind: "component", count: 2 },
  ];
  let released = false;
  const client = {
    async query(sql: string, values: unknown[] = []) {
      writes.push({ sql, values });
      if (sql.includes("GROUP BY entity_kind"))
        return { rows: counts, rowCount: 3 };
      if (
        /INSERT INTO recipe_catalog\.(recipes|ingredients|recipe_components|source_mappings) AS/.test(
          sql,
        )
      )
        return { rows: [], rowCount: JSON.parse(values[0] as string).length };
      return { rows: [], rowCount: 1 };
    },
    release() {
      released = true;
    },
  };
  const result = await importCatalog(
    { connect: async () => client } as unknown as Pick<Pool, "connect">,
    fixture(),
    environment,
  );
  assert.equal(result.status, "loaded");
  assert.equal(writes.at(-1)!.sql, "COMMIT");
  assert.equal(released, true);
  assert.ok(
    writes.every(
      (write) =>
        !/\b(?:UPDATE|DELETE|INSERT INTO) reciprofity\./.test(write.sql),
    ),
  );
  assert.ok(writes.every((write) => !/\bDELETE\b/.test(write.sql)));
  const componentWrite = writes.find((write) =>
    write.sql.startsWith("INSERT INTO recipe_catalog.recipe_components"),
  )!;
  const rows = JSON.parse(componentWrite.values[0] as string);
  assert.equal(rows[1].quantity_raw, "35.270000000000003");
  assert.equal(rows[1].quantity, "35.270000000000003");
  assert.equal(rows[0].unit_raw, "BATCH");
  assert.equal(rows[0].ingredient_id, null);
  assert.equal(rows[1].sub_recipe_id, null);
  const imported = writes.find((write) =>
    write.sql.includes("INSERT INTO recipe_catalog.imports"),
  )!;
  assert.deepEqual(JSON.parse(imported.values[5] as string), fixture());
  const retire = writes.find((write) =>
    write.sql.includes("SET retired_at = now()"),
  )!;
  assert.match(retire.sql, /component.brand_key = \$1/);
  assert.match(retire.sql, /mapping.source_system = \$2/);
  assert.match(retire.sql, /component.recipe_id = ANY\(\$3::uuid\[\]\)/);
});

test("failed writes roll back without activating a partial catalog", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("INSERT INTO recipe_catalog.recipes"))
        throw new Error("simulated constraint failure");
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await assert.rejects(
    importCatalog(
      { connect: async () => client } as unknown as Pick<Pool, "connect">,
      fixture(),
      environment,
    ),
    /constraint failure/,
  );
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.ok(!statements.includes("COMMIT"));
});

test("same validated source is idempotent and checks persisted crosswalk counts", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes("SELECT id, status, counts"))
        return {
          rows: [{ id: validateCatalog(fixture()).importId, status: "active" }],
          rowCount: 1,
        };
      if (sql.includes("GROUP BY entity_kind"))
        return {
          rows: [
            { entity_kind: "recipe", count: 2 },
            { entity_kind: "ingredient", count: 1 },
            { entity_kind: "component", count: 2 },
          ],
          rowCount: 3,
        };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const result = await importCatalog(
    { connect: async () => client } as unknown as Pick<Pool, "connect">,
    fixture(),
    environment,
  );
  assert.equal(result.status, "already_loaded");
  assert.ok(
    statements.every(
      (statement) => !/\b(?:INSERT|UPDATE|DELETE)\b/.test(statement),
    ),
  );
});

test("workbook reader preserves raw quantity text and prep links without prices", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "recipe-catalog-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const recipesFile = path.join(directory, "recipes.xlsx");
  const ingredientsFile = path.join(directory, "ingredients.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Recipe definitions");
  sheet.addRow([
    "Master ID",
    "Master Item Type",
    "Master Item Name",
    "Child ID",
    "Child Item Name",
    "Quantity",
    "Recipe Unit",
    "Item Type",
  ]);
  sheet.addRow(["1", "MENUITEM", "Menu", "2", "Prep", "0.25", "BATCH", "PREP"]);
  sheet.addRow(["2", "PREP", "Prep", "5", "Ingredient", 35.27, "oz", "INGR"]);
  await workbook.xlsx.writeFile(recipesFile);
  // ExcelJS emits the shortest JS numeric spelling. Use the longer numeric
  // XML literal found in the real export to test that the reader preserves it.
  await promisify(execFile)("python3", [
    "-c",
    "from zipfile import ZipFile; from pathlib import Path; import sys; p=Path(sys.argv[1]); a=ZipFile(p); entries=[(i,a.read(i.filename)) for i in a.infolist()]; a.close(); z=ZipFile(p,'w'); [z.writestr(i,b.replace(b'<v>35.27</v>',b'<v>35.270000000000003</v>') if i.filename=='xl/worksheets/sheet1.xml' else b) for i,b in entries]; z.close()",
    recipesFile,
  ]);
  const ingredientBook = new ExcelJS.Workbook();
  const ingredientSheet = ingredientBook.addWorksheet("Ingredients");
  ingredientSheet.addRow(["Item ID", "Name", "Category", "Unit Type"]);
  ingredientSheet.addRow(["5", "Ingredient", "Food", "oz"]);
  await ingredientBook.xlsx.writeFile(ingredientsFile);
  const snapshot = await readMooyahCatalog(recipesFile, ingredientsFile);
  assert.equal(snapshot.recipes.length, 2);
  assert.equal(snapshot.ingredients.length, 1);
  assert.equal(snapshot.components[1]!.quantityRaw, "35.270000000000003");
  assert.equal(snapshot.components[0]!.unitRaw, "BATCH");
  assert.match(String(snapshot.sourceFiles[0]!.sha256), /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(snapshot), /price|costAmount|yieldCost/);
  validateCatalog(snapshot);
});

test("Dunn combined amounts remain verbatim and are never split or guessed", async () => {
  const client = {
    async query(sql: string) {
      if (sql.includes("FROM reciprofity.import_runs"))
        return {
          rows: [
            {
              source_snapshot_id: "source",
              catalog_sha256: "a".repeat(64),
              manifest_sha256: "b".repeat(64),
            },
          ],
        };
      if (sql.includes("SELECT * FROM reciprofity.recipes"))
        return {
          rows: [
            {
              recipe_id: "1",
              name: "Dunn recipe",
              recipe_type: "Prep Recipe",
              position: 1,
            },
          ],
        };
      if (sql.includes("SELECT * FROM reciprofity.ingredients"))
        return { rows: [{ ingredient_id: "2", name: "Milk" }] };
      return {
        rows: [
          {
            component_row_id: "abc",
            recipe_id: "1",
            position: 1,
            source_ordinal: 1,
            component_type: "ingredient",
            component_ingredient_id: "2",
            amount_raw: "1 1/2 scoop (large)",
          },
        ],
      };
    },
  };
  const snapshot = await readDunnCatalog(client as never);
  assert.equal(snapshot.recipes[0]!.kind, "prep");
  assert.equal(snapshot.components[0]!.quantityRaw, "1 1/2 scoop (large)");
  assert.equal(snapshot.components[0]!.quantity, null);
  assert.equal(snapshot.components[0]!.unitRaw, null);
  validateCatalog(snapshot);
});
