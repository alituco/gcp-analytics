import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Pool } from "pg";
import { canonicalJson, catalogId } from "../imports/importCatalog";
import {
  importPosReceipts,
  inspectPosReceiptsFile,
  posReceiptImportId,
  posReceiptsContent,
  validatePosReceipts,
  type InspectedPosReceipts,
  type PosReceiptsArtifact,
} from "./importPosReceipts";
import { parsePosReceiptImportArgs } from "../../../scripts/import_recipe_catalog_pos_receipts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const environment = {
  APP_ENV: "staging",
  PGHOST: "child.invalid",
  PGUSER: "test",
  PGDATABASE: "child",
  PGPASSWORD: "test",
};
function artifact(): PosReceiptsArtifact {
  return {
    schemaVersion: 1,
    brandKey: "mooyah",
    sourceSystem: "plum",
    storeId: "402",
    storeName: "Rockwall #356",
    sourceVersion: "observed-v1",
    receiptVersion: "receipts-v1",
    posCatalogImportId: catalogId(
      "mooyah",
      "pos_catalog",
      "plum",
      "402",
      "observed-v1",
    ),
    catalogSha256: "a".repeat(64),
    dateStart: "2026-03-01",
    dateEnd: "2026-03-01",
    partialDates: ["2026-03-01"],
    sourceFiles: [{ filename: "source.csv", sha256: sha("original source") }],
    nonfoodExclusions: [
      { posId: "491", name: "Sell Gift Card", reason: "Non-food liability" },
    ],
    reconciliation: {
      eligiblePrimaryNetSalesCents: "525",
      groupNetSalesCents: "500",
      orphanNetSalesCents: "25",
      orphanRowCount: 1,
      foodBeverageNetSalesCents: "525",
      groupFoodNetSalesCents: "500",
      excludedGroupNetSalesCents: "0",
      rootGroupCount: 1,
      choiceCount: 1,
    },
    groups: [
      {
        businessDate: "2026-03-01",
        checkId: "123",
        rootJournal: "1",
        posId: "424",
        name: "MOOYAH Cheeseburger Combo",
        role: "combo",
        contextKey: "root",
        signedQuantity: "2",
        netSalesCents: "500",
        sourceLineKey: "123:eoCheckItemArray:1",
        ignoredContextRows: 3,
        choices: [
          {
            journal: "2",
            parentJournal: "1",
            posId: "341",
            name: "Personal Fries",
            role: "side",
            contextKey: "parent:424",
            signedQuantity: "2",
            sourceLineKey: "123:eoCheckItemArray:2",
          },
        ],
      },
    ],
    generatedAt: "2026-10-27T20:00:00Z",
  };
}
function inspect(a = artifact()): InspectedPosReceipts {
  return {
    artifact: a,
    artifactSha256: sha(JSON.stringify(a)),
    contentSha256: sha(canonicalJson(posReceiptsContent(a))),
    sourcesVerified: true,
  };
}
function database(
  options: {
    parent?: boolean;
    old?: Record<string, unknown>;
    wrongIdentity?: boolean;
    failChoice?: boolean;
  } = {},
) {
  const calls: { sql: string; args: unknown[] }[] = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql: string, args: unknown[] = []) {
          calls.push({ sql, args });
          if (
            sql.startsWith(
              "SELECT id,content_sha256,status FROM recipe_catalog.pos_catalog_imports",
            )
          )
            return {
              rows:
                options.parent === false
                  ? []
                  : [
                      {
                        id: artifact().posCatalogImportId,
                        status: "active",
                        content_sha256: "a".repeat(64),
                      },
                    ],
            };
          if (sql.includes("FROM recipe_catalog.pos_receipt_imports i"))
            return { rows: options.old ? [options.old] : [] };
          if (sql.startsWith("SELECT id,pos_id,name,role"))
            return {
              rows: [
                {
                  id: "root-item",
                  pos_id: "424",
                  name: "MOOYAH Cheeseburger Combo",
                  role: "combo",
                  context_key: "root",
                  parent_pos_id: null,
                  observed_from: "2026-03-01",
                  observed_through: "2026-10-19",
                  observation_evidence: {
                    observedNames: { "MOOYAH Cheeseburger Combo": 1 },
                  },
                },
                {
                  id: "side-item",
                  pos_id: "341",
                  name: "Personal Fries",
                  role: "side",
                  context_key: "parent:424",
                  parent_pos_id: "424",
                  observed_from: "2026-03-01",
                  observed_through: "2026-10-19",
                  observation_evidence: {
                    observedNames: {
                      [options.wrongIdentity
                        ? "Family Fries"
                        : "Personal Fries"]: 1,
                    },
                  },
                },
              ],
            };
          if (
            options.failChoice &&
            sql.startsWith("INSERT INTO recipe_catalog.pos_receipt_choices")
          )
            throw new Error("Choice insert failed");
          return { rows: [] };
        },
        release() {
          released = true;
        },
      };
    },
  } as unknown as Pick<Pool, "connect">;
  return { pool, calls, released: () => released };
}
const writes = (db: ReturnType<typeof database>) =>
  db.calls.filter((c) => /^(?:INSERT|UPDATE)/.test(c.sql));

test("receipt facts reconcile root descendants once and retain orphan/partial/nonfood metadata", () => {
  const a = artifact();
  assert.equal(validatePosReceipts(a), a);
  assert.equal(a.groups[0]!.netSalesCents, "500");
  assert.equal(a.groups[0]!.choices[0]!.signedQuantity, "2");
  assert.deepEqual(a.partialDates, ["2026-03-01"]);
  assert.equal(a.reconciliation.orphanNetSalesCents, "25");
  const changed = structuredClone(a);
  changed.generatedAt = "2026-10-28T00:00:00Z";
  assert.equal(
    sha(canonicalJson(posReceiptsContent(a))),
    sha(canonicalJson(posReceiptsContent(changed))),
  );
  assert.equal(posReceiptImportId(a), posReceiptImportId(changed));
});
test("duplicate physical journals, broken parent contexts and unreconciled cents fail", () => {
  const changes: [string, (a: PosReceiptsArtifact) => void][] = [
    [
      "duplicate",
      (a) => {
        a.groups[0]!.choices.push({ ...a.groups[0]!.choices[0]! });
      },
    ],
    [
      "parent",
      (a) => {
        a.groups[0]!.choices[0]!.parentJournal = "other";
      },
    ],
    [
      "context",
      (a) => {
        a.groups[0]!.choices[0]!.contextKey = "parent:425";
      },
    ],
    [
      "fractional cents",
      (a) => {
        a.groups[0]!.netSalesCents = "500.25";
      },
    ],
    [
      "reconciliation",
      (a) => {
        a.reconciliation.groupNetSalesCents = "499";
      },
    ],
    [
      "wrong parent scope",
      (a) => {
        a.storeId = "42";
      },
    ],
    [
      "partial date",
      (a) => {
        a.partialDates = ["2026-02-30"];
      },
    ],
    [
      "out of range",
      (a) => {
        a.groups[0]!.businessDate = "2026-02-28";
      },
    ],
    [
      "quantity",
      (a) => {
        a.groups[0]!.signedQuantity = "Infinity";
      },
    ],
  ];
  for (const [label, change] of changes) {
    const a = artifact();
    change(a);
    assert.throws(() => validatePosReceipts(a), Error, label);
  }
  const a = artifact() as unknown as Record<string, unknown>;
  a.prices = [{ cost: 1 }];
  assert.throws(() => validatePosReceipts(a), /unrecognized fields/);
});
test("dry-run validates the saved catalog identity without copying mappings or writing", async () => {
  const db = database(),
    result = await importPosReceipts(db.pool, inspect(), { apply: false });
  assert.equal(result.groups, 1);
  assert.equal(result.choices, 1);
  assert.equal(writes(db).length, 0);
  assert.equal(db.calls[0]!.sql, "BEGIN READ ONLY");
  assert.equal(db.calls.at(-1)!.sql, "COMMIT");
  assert.equal(db.released(), true);
  assert.equal(
    db.calls.some((c) =>
      /pos_recipe_mappings|recipe_costs|purchase_observations/.test(c.sql),
    ),
    false,
  );
});
test("apply batches immutable receipt facts and rolls back the complete population on failure", async () => {
  const db = database();
  await importPosReceipts(db.pool, inspect(), { apply: true, environment });
  assert.equal(writes(db).length, 4);
  const roots = db.calls.find((c) =>
    c.sql.startsWith("INSERT INTO recipe_catalog.pos_receipt_groups"),
  )!;
  const rows = JSON.parse(String(roots.args[3]));
  assert.equal(rows[0].catalog_item_id, "root-item");
  assert.equal(rows[0].net_sales_cents, "500");
  const choices = db.calls.find((c) =>
    c.sql.startsWith("INSERT INTO recipe_catalog.pos_receipt_choices"),
  )!;
  assert.equal(JSON.parse(String(choices.args[3]))[0].group_id, rows[0].id);
  const failed = database({ failChoice: true });
  await assert.rejects(
    importPosReceipts(failed.pool, inspect(), { apply: true, environment }),
    /Choice insert failed/,
  );
  assert.equal(failed.calls.at(-1)!.sql, "ROLLBACK");
  assert.equal(
    failed.calls.some((c) => c.sql === "COMMIT"),
    false,
  );
});
test("same receipt version is idempotent and changed or incomplete saved populations cannot be reused", async () => {
  const input = inspect(),
    old = {
      id: posReceiptImportId(input.artifact),
      content_sha256: input.contentSha256,
      status: "active",
      group_count: 1,
      choice_count: 1,
      actual_groups: "1",
      actual_choices: "1",
    };
  const db = database({ old });
  const result = await importPosReceipts(db.pool, input, {
    apply: true,
    environment,
  });
  assert.equal(result.unchanged, true);
  assert.equal(writes(db).length, 0);
  for (const override of [
    { content_sha256: "b".repeat(64) },
    { status: "superseded" },
    { actual_groups: "0" },
  ]) {
    const bad = database({ old: { ...old, ...override } });
    await assert.rejects(
      importPosReceipts(bad.pool, input, { apply: false }),
      /cannot be reused/,
    );
    assert.equal(writes(bad).length, 0);
  }
});
test("wrong or missing catalog and unproven source identities are rejected before receipt writes", async () => {
  for (const options of [{ parent: false }, { wrongIdentity: true }]) {
    const db = database(options);
    await assert.rejects(
      importPosReceipts(db.pool, inspect(), { apply: true, environment }),
      /catalog|evidence/,
    );
    assert.equal(writes(db).length, 0);
  }
  const db = database();
  await assert.rejects(
    importPosReceipts(db.pool, inspect(), {
      apply: true,
      environment: { ...environment, APP_ENV: "production" },
    }),
    /staging/,
  );
  assert.equal(db.calls.length, 0);
  const forged = inspect();
  forged.contentSha256 = "b".repeat(64);
  await assert.rejects(
    importPosReceipts(db.pool, forged, { apply: false }),
    /integrity mismatch/,
  );
});
test("file inspection verifies source bytes and rejects changed files or escaping source paths", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pos-receipts-"));
  try {
    const a = artifact(),
      file = path.join(dir, "artifact.json");
    await writeFile(path.join(dir, "source.csv"), "original source");
    await writeFile(file, JSON.stringify(a));
    const checked = await inspectPosReceiptsFile(file, { sourceRoot: dir });
    assert.equal(checked.sourcesVerified, true);
    await writeFile(path.join(dir, "source.csv"), "changed");
    await assert.rejects(
      inspectPosReceiptsFile(file, { sourceRoot: dir }),
      /source hash changed/,
    );
    a.sourceFiles[0]!.filename = "../outside.csv";
    await writeFile(file, JSON.stringify(a));
    await assert.rejects(
      inspectPosReceiptsFile(file, { sourceRoot: dir }),
      /Unsafe/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("CLI requires source root, never defaults to apply and protects the input artifact", () => {
  assert.throws(
    () => parsePosReceiptImportArgs(["--artifact-file", "a.json"]),
    /required/,
  );
  const args = parsePosReceiptImportArgs([
    "--artifact-file",
    "a.json",
    "--source-root",
    ".",
  ]);
  assert.equal(args.apply, false);
  assert.throws(
    () =>
      parsePosReceiptImportArgs([
        "--artifact-file",
        "a.json",
        "--source-root",
        ".",
        "--result-file",
        "a.json",
      ]),
    /overwrite/,
  );
  assert.throws(
    () =>
      parsePosReceiptImportArgs([
        "--artifact-file",
        "a.json",
        "--source-root",
        ".",
        "--production",
      ]),
    /Unknown/,
  );
});
