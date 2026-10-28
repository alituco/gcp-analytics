import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Pool } from "pg";
import { canonicalJson } from "./importCatalog";
import {
  validateCosts,
  importCosts,
  inspectCostsFile,
  type CostArtifact,
  type InspectedCosts,
} from "./importCosts";

const environment = {
  APP_ENV: "staging",
  PGHOST: "child.invalid",
  PGDATABASE: "child",
  PGUSER: "test",
  PGPASSWORD: "test",
};
function artifact(): CostArtifact {
  return {
    brandKey: "mooyah",
    calculationVersion: "review-v1",
    purchasePeriod: { start: "2026-09-21", end: "2026-09-27" },
    sourceFiles: [{ filename: "recipes.xlsx", sha256: "a".repeat(64) }],
    recipes: [
      {
        recipeSourceId: "110",
        recipeType: "menu",
        locationId: "117",
        locationName: "Store 117",
        status: "supported",
        basis: "menu_definition",
        totalCost: "0.52",
        knownSubtotal: "0.52",
        currency: "USD",
        purchasePeriod: { start: "2026-09-21", end: "2026-09-27" },
        assumptions: ["One 3.9 oz cup"],
        issues: [],
        operationsApproval: "Pending",
        lines: [
          {
            sourcePosition: 1,
            ingredientSourceId: "1001",
            description: "Applesauce Natural 3.9 Oz",
            quantity: "1",
            unit: "ea",
            unitCost: "0.520000000001",
            cost: "0.52",
            status: "supported",
            supplier: "Sysco",
            productSkus: ["0377384"],
            sourceRefs: ["recipes.xlsx:row:2"],
          },
        ],
      },
    ],
  };
}
function inspected(value = artifact()): InspectedCosts {
  const normalized = validateCosts(value);
  return {
    artifact: normalized,
    artifactSha256: createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex"),
    contentSha256: createHash("sha256")
      .update(canonicalJson(normalized))
      .digest("hex"),
  };
}
const recipeId = "00000000-0000-4000-8000-000000000001",
  ingredientId = "00000000-0000-4000-8000-000000000002",
  componentId = "00000000-0000-4000-8000-000000000003";
function database(
  options: {
    missing?: boolean;
    badDefinition?: boolean;
    wrongComponent?: boolean;
    failLines?: boolean;
  } = {},
) {
  const statements: { sql: string; values: unknown[] }[] = [],
    runs: unknown[] = [],
    costs: Record<string, unknown>[] = [],
    lines: Record<string, unknown>[] = [];
  let releases = 0;
  return {
    statements,
    runs,
    costs,
    lines,
    releases: () => releases,
    pool: {
      async connect() {
        return {
          async query(sql: string, values: unknown[] = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT id, source_files"))
              return {
                rows: [
                  {
                    id: "definition-id",
                    source_files: [
                      {
                        filename: "recipes.xlsx",
                        sha256: options.badDefinition
                          ? "b".repeat(64)
                          : "a".repeat(64),
                      },
                    ],
                  },
                ],
              };
            if (
              sql.startsWith(
                "SELECT id,definition_import_id FROM recipe_catalog.cost_runs",
              )
            )
              return { rows: runs };
            if (sql.includes("SELECT mapping.entity_kind"))
              return {
                rows: options.missing
                  ? []
                  : [
                      {
                        entity_kind: "recipe",
                        external_id: "110",
                        recipe_id: recipeId,
                        kind: "menu",
                      },
                      {
                        entity_kind: "ingredient",
                        external_id: "1001",
                        ingredient_id: ingredientId,
                      },
                    ],
              };
            if (sql.startsWith("SELECT id, supplier"))
              return {
                rows: [{ id: "product-id", supplier: "Sysco", sku: "0377384" }],
              };
            if (sql.startsWith("SELECT id,recipe_id"))
              return {
                rows: [
                  {
                    id: componentId,
                    recipe_id: recipeId,
                    position: options.wrongComponent ? 2 : 1,
                    ingredient_id: ingredientId,
                    sub_recipe_id: null,
                  },
                ],
              };
            if (sql.startsWith("INSERT INTO recipe_catalog.cost_runs")) {
              runs.push({ id: values[0], definition_import_id: values[1] });
              return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith("INSERT INTO recipe_catalog.recipe_costs")) {
              const rows = JSON.parse(values[0] as string);
              costs.push(...rows);
              return { rowCount: rows.length, rows: [] };
            }
            if (
              sql.startsWith("INSERT INTO recipe_catalog.recipe_cost_lines")
            ) {
              if (options.failLines)
                throw new Error("simulated line write failure");
              const rows = JSON.parse(values[0] as string);
              lines.push(...rows);
              return { rowCount: rows.length, rows: [] };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {
            releases++;
          },
        };
      },
    } as unknown as Pick<Pool, "connect">,
  };
}
test("cost validation preserves exact SKU, price precision and Pending approval", () => {
  const result = validateCosts(artifact());
  assert.equal(result.recipes[0]!.lines[0]!.productSkus![0], "0377384");
  assert.equal(result.recipes[0]!.lines[0]!.unitCost, "0.520000000001");
  assert.equal(result.recipes[0]!.operationsApproval, "Pending");
});
test("missing totals stay null while a verified zero is complete", () => {
  const value = artifact(),
    row = value.recipes[0]!;
  row.status = "incomplete";
  row.totalCost = null;
  row.knownSubtotal = null;
  row.lines[0]!.cost = null;
  row.lines[0]!.status = "missing";
  assert.equal(validateCosts(value).recipes[0]!.knownSubtotal, null);
  row.knownSubtotal = "0";
  assert.throws(() => validateCosts(value), /Unknown subtotal/);
  row.status = "supported";
  row.totalCost = "0";
  row.lines[0]!.cost = "0";
  row.lines[0]!.status = "supported";
  assert.equal(validateCosts(value).recipes[0]!.totalCost, "0");
});
test("duplicate identities, arithmetic mismatches, invented approvals and unbound evidence fail", () => {
  const duplicate = artifact();
  duplicate.recipes.push({ ...duplicate.recipes[0]! });
  assert.throws(() => validateCosts(duplicate), /Duplicate recipe/);
  const mismatch = artifact();
  mismatch.recipes[0]!.totalCost = "1.00";
  assert.throws(() => validateCosts(mismatch), /does not equal/);
  const missing = artifact();
  missing.recipes[0]!.lines[0]!.sourceRefs = ["other.xlsx:2"];
  assert.throws(() => validateCosts(missing), /no hashed source/);
  const approval = artifact() as unknown as {
    recipes: Record<string, unknown>[];
  };
  approval.recipes[0]!.operationsApproval = "Approved";
  assert.throws(() => validateCosts(approval), /Pending/);
  const date = artifact();
  date.purchasePeriod = { start: "2026-02-30", end: "2026-03-01" };
  assert.throws(() => validateCosts(date), /valid ISO/);
});
test("environment and fingerprint guards execute before connecting", async () => {
  const pool = {
    async connect() {
      throw new Error("must not connect");
    },
  };
  await assert.rejects(
    importCosts(pool as never, inspected(), {
      apply: true,
      environment: { ...environment, APP_ENV: "production" },
    }),
    /APP_ENV=staging/,
  );
  const changed = inspected();
  changed.artifact.recipes[0]!.assumptions.push("tampered");
  await assert.rejects(
    importCosts(pool as never, changed, { apply: true, environment }),
    /fingerprint/,
  );
});
test("dry run resolves definition, ingredient and component identities without writes", async () => {
  const db = database(),
    result = await importCosts(db.pool, inspected(), {
      apply: false,
      environment,
    });
  assert.equal(result.status, "validated");
  assert.equal(result.estimates, 1);
  assert.equal(
    db.statements[0]!.sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  assert.ok(
    db.statements.every(
      ({ sql }) => !/INSERT|UPDATE|DELETE|pg_advisory_xact_lock/.test(sql),
    ),
  );
  assert.equal(db.releases(), 1);
});
test("stale definition hashes, unknown mappings and wrong component positions abort before inserts", async () => {
  for (const [options, pattern] of [
    [{ badDefinition: true }, /does not match active definition/],
    [{ missing: true }, /Missing active Mooyah recipe/],
    [{ wrongComponent: true }, /position\/identity/],
  ] as const) {
    const db = database(options);
    await assert.rejects(
      importCosts(db.pool, inspected(), { apply: true, environment }),
      pattern,
    );
    assert.equal(db.statements.at(-1)!.sql, "ROLLBACK");
    assert.ok(db.statements.every(({ sql }) => !/^INSERT/.test(sql)));
  }
});
test("atomic immutable snapshots retain dates, reference exact components, and repeat without writes", async () => {
  const db = database(),
    value = inspected();
  assert.equal(
    (await importCosts(db.pool, value, { apply: true, environment })).status,
    "loaded",
  );
  assert.equal(db.costs[0]!.purchase_start, "2026-09-21");
  assert.equal(db.lines[0]!.component_id, componentId);
  assert.equal(db.lines[0]!.product_id, "product-id");
  assert.deepEqual(db.lines[0]!.product_skus, ["0377384"]);
  const offset = db.statements.length;
  assert.equal(
    (await importCosts(db.pool, value, { apply: true, environment })).status,
    "already_loaded",
  );
  assert.ok(
    db.statements
      .slice(offset)
      .every(({ sql }) => !/INSERT|UPDATE|DELETE/.test(sql)),
  );
  const runInsert = db.statements.find(({ sql }) =>
    sql.startsWith("INSERT INTO recipe_catalog.cost_runs"),
  )!;
  assert.equal(runInsert.values[1], "definition-id");
  assert.match(runInsert.sql, /definition_import_id/);
});
test("same source bytes imported under another definition cannot reuse a stale cost run", async () => {
  const db = database();
  db.runs.push({ id: "old-run", definition_import_id: "old-definition" });
  await assert.rejects(
    importCosts(db.pool, inspected(), { apply: true, environment }),
    /another definition import/,
  );
  assert.equal(db.statements.at(-1)!.sql, "ROLLBACK");
  assert.ok(db.statements.every(({ sql }) => !/^INSERT/.test(sql)));
});
test("partially priced prep input contributes known subtotal while total remains unavailable", async () => {
  const value = artifact(),
    row = value.recipes[0]!;
  row.status = "incomplete";
  row.totalCost = null;
  row.knownSubtotal = "0.062113";
  row.lines[0]!.cost = null;
  row.lines[0]!.status = "missing";
  row.lines[0]!.knownSubtotal = "0.062113";
  const db = database();
  await importCosts(db.pool, inspected(value), { apply: true, environment });
  assert.equal(db.costs[0]!.total_cost, null);
  assert.equal(db.lines[0]!.cost, null);
  assert.equal(db.lines[0]!.known_subtotal, "0.062113");
});
test("multi-SKU cost pools never claim one selected supplier product", async () => {
  const value = artifact();
  value.recipes[0]!.lines[0]!.productSkus!.push("different");
  const db = database();
  await importCosts(db.pool, inspected(value), { apply: true, environment });
  assert.equal(db.lines[0]!.product_id, null);
});
test("write failures roll back and never commit a partial cost run", async () => {
  const db = database({ failLines: true });
  await assert.rejects(
    importCosts(db.pool, inspected(), { apply: true, environment }),
    /simulated/,
  );
  assert.equal(db.statements.at(-1)!.sql, "ROLLBACK");
  assert.ok(db.statements.every(({ sql }) => sql !== "COMMIT"));
  assert.equal(db.releases(), 1);
});
test("inspection hashes artifact bytes and verifies actual source file contents", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "recipe-costs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "costs.json"),
    sourceName =
      "gcp-backend/src/services/recipeCatalog/imports/importCosts.test.ts",
    source = await readFile(__filename),
    value = artifact();
  value.sourceFiles = [
    {
      filename: sourceName,
      sha256: createHash("sha256").update(source).digest("hex"),
    },
  ];
  value.recipes[0]!.lines[0]!.sourceRefs = [`${sourceName}:fixture`];
  const bytes = JSON.stringify(value);
  await writeFile(filename, bytes);
  const inspection = await inspectCostsFile(filename);
  assert.equal(
    inspection.artifactSha256,
    createHash("sha256").update(bytes).digest("hex"),
  );
  value.sourceFiles[0]!.sha256 = "b".repeat(64);
  await writeFile(filename, JSON.stringify(value));
  await assert.rejects(inspectCostsFile(filename), /source file hash changed/);
});
