import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Pool } from "pg";

import { canonicalJson } from "./importCatalog";
import {
  importProductLinks,
  inspectProductLinksFile,
  validateProductLinks,
  type InspectedProductLinks,
  type ProductLinksArtifact,
} from "./importProducts";
import { parseProductImportArgs } from "../../../scripts/import_recipe_catalog_products";

const environment = {
  APP_ENV: "staging",
  PGHOST: "child.invalid",
  PGDATABASE: "child",
  PGUSER: "test",
  PGPASSWORD: "test",
};

function artifact(): ProductLinksArtifact {
  return {
    brandKey: "mooyah",
    sourceFiles: [{ filename: "catalog.xlsx", sha256: "a".repeat(64) }],
    links: [
      {
        ingredientSourceId: "1053",
        supplier: "SYSCO",
        sku: "0377384",
        name: "Apple Juice",
        pack: "32 count",
        mappingStatus: "accepted",
        sourceRefs: ["catalog.xlsx:Sheet1:2"],
        scope: "identity_only",
        operationsApproval: "Pending",
        storeIds: ["117"],
        acceptedAt: "2026-10-15T12:00:00Z",
      },
    ],
  };
}

function inspect(value = artifact()): InspectedProductLinks {
  return {
    artifact: value,
    artifactSha256: createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex"),
    contentSha256: createHash("sha256")
      .update(canonicalJson(value))
      .digest("hex"),
  };
}
test("ingredient equivalent conversions require an explicit physical pack and explanation", () => {
  const a = artifact();
  Object.assign(a.links[0]!, {
    matchKind: "ingredient_equivalent",
    costingPack: "24 x 1 EA",
    conversionReason: "24 individual buns shown in source pack",
  });
  assert.equal(validateProductLinks(a).links[0]!.costingPack, "24 x 1 EA");
  delete a.links[0]!.conversionReason;
  assert.throws(() => validateProductLinks(a), /Conversion reason/);
  Object.assign(a.links[0]!, {
    conversionReason: "invalid",
    costingPack: "1 x LUG",
  });
  assert.throws(() => validateProductLinks(a), /physical costing pack/);
});

function fakeDatabase(
  options: { missingIngredient?: boolean; failLink?: boolean } = {},
) {
  const products: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  const statements: { sql: string; values: unknown[] }[] = [];
  let releaseCount = 0;
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          statements.push({ sql, values });
          if (sql.includes("SELECT mapping.external_id")) {
            return {
              rows: options.missingIngredient
                ? []
                : (values[0] as string[]).map((external_id, index) => ({
                    external_id,
                    ingredient_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
                  })),
              rowCount: 1,
            };
          }
          if (sql.includes("FROM recipe_catalog.products product"))
            return { rows: products, rowCount: products.length };
          if (sql.startsWith("SELECT ingredient_id, product_id"))
            return { rows: links, rowCount: links.length };
          if (sql.startsWith("INSERT INTO recipe_catalog.products")) {
            const rows = JSON.parse(values[0] as string);
            for (const row of rows) {
              const old = products.findIndex(
                (product) => product.id === row.id,
              );
              if (old >= 0) products[old] = row;
              else products.push(row);
            }
            return { rows: [], rowCount: rows.length };
          }
          if (
            sql.startsWith("INSERT INTO recipe_catalog.ingredient_products")
          ) {
            if (options.failLink)
              throw new Error("simulated product-link failure");
            const rows = JSON.parse(values[0] as string);
            for (const row of rows) {
              const old = links.findIndex(
                (link) =>
                  link.ingredient_id === row.ingredient_id &&
                  link.product_id === row.product_id,
              );
              if (old >= 0) links[old] = row;
              else links.push(row);
            }
            return { rows: [], rowCount: rows.length };
          }
          return { rows: [], rowCount: 1 };
        },
        release() {
          releaseCount += 1;
        },
      };
    },
  };
  return {
    pool: pool as unknown as Pick<Pool, "connect">,
    statements,
    products,
    links,
    releases: () => releaseCount,
  };
}

test("artifact validation preserves leading zeros and source acceptance context", () => {
  const result = validateProductLinks(artifact());
  assert.equal(result.links[0]!.sku, "0377384");
  assert.equal(result.links[0]!.operationsApproval, "Pending");
  assert.deepEqual(result.links[0]!.storeIds, ["117"]);
  assert.deepEqual(result.links[0]!.sourceRefs, ["catalog.xlsx:Sheet1:2"]);
});

test("bad SKUs, duplicate links, missing provenance and non-Mooyah sources are rejected", () => {
  const numericSku = artifact() as unknown as {
    links: Record<string, unknown>[];
  };
  numericSku.links[0]!.sku = 377384;
  assert.throws(() => validateProductLinks(numericSku), /SKU must be/);
  const duplicate = artifact();
  duplicate.links.push({ ...duplicate.links[0]! });
  assert.throws(
    () => validateProductLinks(duplicate),
    /Duplicate ingredient\/product link/,
  );
  const noRefs = artifact();
  noRefs.links[0]!.sourceRefs = [];
  assert.throws(() => validateProductLinks(noRefs), /source references/);
  const noHash = artifact();
  noHash.sourceFiles[0]!.sha256 = "bad";
  assert.throws(() => validateProductLinks(noHash), /SHA-256/);
  assert.throws(
    () => validateProductLinks({ ...artifact(), brandKey: "dunn_brothers" }),
    /Mooyah/,
  );
  assert.throws(
    () => validateProductLinks({ ...artifact(), links: [] }),
    /empty/,
  );
});

test("one product can link multiple ingredients but contradictory descriptions fail", () => {
  const value = artifact();
  value.links.push({ ...value.links[0]!, ingredientSourceId: "9999" });
  assert.equal(validateProductLinks(value).links.length, 2);
  value.links[1]!.pack = "different pack";
  assert.throws(
    () => validateProductLinks(value),
    /Conflicting description or pack/,
  );
});

test("pricing fields are not accepted in the identity-only artifact", () => {
  const value = artifact();
  value.links[0]!.cost = 12;
  assert.throws(() => validateProductLinks(value), /unsupported field cost/);
});

test("source references bind to hashed files and optional metadata keeps valid JSON types", () => {
  const missingFile = artifact();
  missingFile.links[0]!.sourceRefs = ["unlisted.xlsx:row:2"];
  assert.throws(
    () => validateProductLinks(missingFile),
    /no hashed source file/,
  );
  const badTime = artifact();
  badTime.links[0]!.acceptedAt = "not a timestamp";
  assert.throws(() => validateProductLinks(badTime), /valid source timestamp/);
  const badStore = artifact();
  badStore.links[0]!.storeIds = [117];
  assert.throws(() => validateProductLinks(badStore), /Store ID must be/);
  const badScope = artifact();
  badScope.links[0]!.scope = {};
  assert.throws(() => validateProductLinks(badScope), /scope must be/);
});

test("artifact file inspection records exact bytes and canonical content hashes", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "product-links-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "links.json");
  const bytes = JSON.stringify(artifact(), null, 2) + "\n";
  await writeFile(filename, bytes);
  const inspected = await inspectProductLinksFile(filename);
  assert.equal(
    inspected.artifactSha256,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.equal(inspected.contentSha256, inspect().contentSha256);
});

test("staging guard and content fingerprint checks happen before connecting", async () => {
  const pool = {
    async connect() {
      throw new Error("must not connect");
    },
  };
  await assert.rejects(
    importProductLinks(pool as never, inspect(), {
      apply: true,
      environment: { ...environment, APP_ENV: "production" },
    }),
    /APP_ENV=staging/,
  );
  const changed = inspect();
  changed.artifact.links[0]!.name = "changed";
  await assert.rejects(
    importProductLinks(pool as never, changed, { apply: true, environment }),
    /fingerprint/,
  );
});

test("dry run resolves real ingredient crosswalks without acquiring a write lock or writing", async () => {
  const database = fakeDatabase();
  const result = await importProductLinks(database.pool, inspect(), {
    apply: false,
    environment,
  });
  assert.equal(result.status, "validated");
  assert.equal(result.products, 1);
  assert.equal(result.ingredientLinks, 1);
  assert.equal(
    database.statements[0]!.sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  assert.ok(
    database.statements.every(
      ({ sql }) =>
        !/\b(?:INSERT|UPDATE|DELETE|pg_advisory_xact_lock)\b/.test(sql),
    ),
  );
  assert.match(
    database.statements[1]!.sql,
    /mapping\.source_system = 'mooyah_workbook'/,
  );
});

test("missing ingredient mappings abort before product or link writes", async () => {
  const database = fakeDatabase({ missingIngredient: true });
  await assert.rejects(
    importProductLinks(database.pool, inspect(), { apply: true, environment }),
    /Missing active Mooyah ingredient source mapping/,
  );
  assert.equal(database.statements.at(-1)!.sql, "ROLLBACK");
  assert.ok(database.statements.every(({ sql }) => !/\bINSERT\b/.test(sql)));
  assert.equal(database.releases(), 1);
});

test("loads identities with provenance and reimports without data or timestamp writes", async () => {
  const database = fakeDatabase();
  const value = inspect();
  const first = await importProductLinks(database.pool, value, {
    apply: true,
    environment,
  });
  assert.equal(first.status, "loaded");
  assert.equal(database.products[0]!.sku, "0377384");
  const productData = database.products[0]!.source_data as Record<
    string,
    unknown
  >;
  assert.equal(productData.artifactSha256, value.artifactSha256);
  assert.deepEqual(productData.sourceFiles, artifact().sourceFiles);
  assert.deepEqual(productData.links, artifact().links);
  const linkData = database.links[0]!.source_data as Record<string, unknown>;
  assert.equal((linkData.importHistory as unknown[]).length, 1);
  const offset = database.statements.length;
  const second = await importProductLinks(database.pool, value, {
    apply: true,
    environment,
  });
  assert.equal(second.status, "already_loaded");
  assert.ok(
    database.statements
      .slice(offset)
      .every(({ sql }) => !/\b(?:INSERT|UPDATE|DELETE)\b/.test(sql)),
  );
});

test("new artifacts retain old provenance without deleting unrelated catalog links", async () => {
  const database = fakeDatabase();
  await importProductLinks(database.pool, inspect(), {
    apply: true,
    environment,
  });
  (database.products[0]!.source_data as Record<string, unknown>).externalNote =
    "Keep existing product metadata";
  const updated = artifact();
  updated.links[0]!.mappingStatus = "needs_review";
  await importProductLinks(database.pool, inspect(updated), {
    apply: true,
    environment,
  });
  const linkData = database.links[0]!.source_data as Record<string, unknown>;
  assert.equal((linkData.importHistory as unknown[]).length, 2);
  assert.equal(database.links[0]!.mapping_status, "needs_review");
  assert.equal(
    (database.products[0]!.source_data as Record<string, unknown>).externalNote,
    "Keep existing product metadata",
  );
  assert.ok(database.statements.every(({ sql }) => !/\bDELETE\b/.test(sql)));
  assert.ok(
    database.statements
      .filter(({ sql }) => /\bINSERT\b/.test(sql))
      .every(({ sql }) => sql.includes("'mooyah'")),
  );
});

test("constraint failure rolls back and does not commit a partial mapping", async () => {
  const database = fakeDatabase({ failLink: true });
  await assert.rejects(
    importProductLinks(database.pool, inspect(), { apply: true, environment }),
    /product-link failure/,
  );
  assert.equal(database.statements.at(-1)!.sql, "ROLLBACK");
  assert.ok(database.statements.every(({ sql }) => sql !== "COMMIT"));
  assert.equal(database.releases(), 1);
});

test("CLI requires an explicit artifact path and defaults to dry run", () => {
  assert.throws(() => parseProductImportArgs([]), /--links-file is required/);
  assert.throws(
    () => parseProductImportArgs(["--links-file"]),
    /requires a path/,
  );
  assert.throws(
    () => parseProductImportArgs(["--allow-production"]),
    /Unknown/,
  );
  assert.equal(
    parseProductImportArgs(["--links-file", "links.json"]).apply,
    false,
  );
  assert.equal(
    parseProductImportArgs(["--links-file", "links.json", "--apply"]).apply,
    true,
  );
});

for (const [sourceKey, provenance] of Object.entries({
  itradePackReview: { packKey: "8x1.5 LB", confirmedBy: "72" },
  itradePurchasePack: {
    packKey: "8x1.5 LB",
    importedAt: "2026-12-04T00:00:00Z",
  },
})) {
  test(`catalog reimports preserve ${sourceKey} packs and reject contradictory replacements`, async () => {
    const database = fakeDatabase();
    const value = artifact();
    value.links[0]!.pack = null;
    const apply = () =>
      importProductLinks(database.pool, inspect(value), {
        apply: true,
        environment,
      });
    await apply();
    const product = database.products[0]!;
    product.pack = "8x1.5 LB";
    (product.source_data as Record<string, unknown>)[sourceKey] = provenance;
    assert.equal((await apply()).status, "already_loaded");
    value.links[0]!.pack = "4x2 LB";
    await assert.rejects(apply(), /Catalog pack conflicts/);
    assert.equal(database.statements.at(-1)?.sql, "ROLLBACK");
  });
}
