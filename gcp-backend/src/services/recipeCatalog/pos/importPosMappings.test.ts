import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import { canonicalJson, catalogId } from "../imports/importCatalog";
import {
  importPosMappings,
  normalizedPosName,
  posCatalogSnapshot,
  posItemKey,
  validateAutomaticPosTarget,
  validatePosMappings,
  type InspectedPosMappings,
  type PosMappingsArtifact,
  type PosRecipeTarget,
} from "./importPosMappings";
import { parsePosMappingImportArgs } from "../../../scripts/import_recipe_catalog_pos_mappings";

const environment = {
  APP_ENV: "staging",
  PGHOST: "child.invalid",
  PGDATABASE: "child",
  PGUSER: "test",
  PGPASSWORD: "test",
};
const target: PosRecipeTarget = {
  recipe_id: "11111111-1111-4111-8111-111111111111",
  definition_import_id: "22222222-2222-4222-8222-222222222222",
  source_id: "81",
  name: "Personal Fries",
  kind: "menu",
};
function artifact(): PosMappingsArtifact {
  return {
    schemaVersion: 1,
    brandKey: "mooyah",
    sourceSystem: "plum",
    storeId: "402",
    sourceVersion: "receipt-observations-v1",
    recipeSourceSystem: "mooyah_workbook",
    inspectionStatus: "pending_access",
    capturedAt: null,
    sourceFiles: [{ filename: "receipts.csv", sha256: "a".repeat(64) }],
    items: [
      {
        posId: "81",
        name: "Personal Fries",
        itemType: "root_sale",
        role: "side",
        size: null,
        contextKey: "root",
        parentPosId: null,
        groupId: null,
        identityHold: false,
        observedFrom: "2026-03-01",
        observedThrough: "2026-10-19",
        observationEvidence: {
          sourceRef: "receipts.csv:42",
          observedNames: { "Personal Fries": 2 },
        },
        raw: { posId: "81" },
      },
    ],
    mappings: [
      {
        posId: "81",
        role: "side",
        contextKey: "root",
        recipeSourceId: "81",
        decision: "auto_exact",
        method: "exact_id_name_role",
        scopeBasis: "observed_receipts",
        notes: "",
        evidence: { sourceRef: "receipts.csv:42" },
        expectedVersion: 0,
      },
    ],
  };
}
function inspect(a = artifact()): InspectedPosMappings {
  return {
    artifact: a,
    artifactSha256: createHash("sha256")
      .update(JSON.stringify(a))
      .digest("hex"),
    catalogSha256: createHash("sha256")
      .update(canonicalJson(posCatalogSnapshot(a)))
      .digest("hex"),
  };
}
function previous(a = artifact(), overrides: Record<string, unknown> = {}) {
  const importId = catalogId(
    a.brandKey,
    "pos_catalog",
    a.sourceSystem,
    a.storeId,
    a.sourceVersion,
  );
  return {
    item_id: catalogId(
      a.brandKey,
      "pos_item",
      importId,
      posItemKey(a.items[0]!),
    ),
    recipe_id: target.recipe_id,
    definition_import_id: target.definition_import_id,
    decision: "auto_exact",
    method: "exact_id_name_role",
    scope_basis: "observed_receipts",
    evidence: a.mappings[0]!.evidence,
    notes: "",
    reviewed_by: null,
    version: 2,
    ...overrides,
  };
}
function database(
  options: {
    oldImport?: Record<string, unknown>;
    previous?: Record<string, unknown>[];
    targets?: PosRecipeTarget[];
    actor?: boolean;
    failAudit?: boolean;
  } = {},
) {
  const calls: { sql: string; args: unknown[] }[] = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql: string, args: unknown[] = []) {
          calls.push({ sql, args });
          if (sql.includes("FROM public.users"))
            return { rows: options.actor === false ? [] : [{ id: 7 }] };
          if (sql.startsWith("SELECT id,content_sha256,status"))
            return { rows: options.oldImport ? [options.oldImport] : [] };
          if (sql.startsWith("SELECT r.id"))
            return { rows: options.targets ?? [target] };
          if (sql.startsWith("SELECT m.*"))
            return { rows: options.previous ?? [] };
          if (sql.startsWith("WITH saved") && options.failAudit)
            throw new Error("Audit insert failed");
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
const writes = (calls: { sql: string }[]) =>
  calls.filter((x) => /^(INSERT|UPDATE|WITH saved)/.test(x.sql));

test("POS input preserves store/source/context and treats capture time separately from observations", () => {
  const a = artifact();
  assert.equal(validatePosMappings(a).inspectionStatus, "pending_access");
  a.capturedAt = "2026-10-27T18:00:00Z";
  assert.throws(() => validatePosMappings(a), /capture time/);
  a.inspectionStatus = "captured";
  assert.equal(validatePosMappings(a).items[0]!.observedFrom, "2026-03-01");
  a.items[0]!.observedFrom = "2026-02-30";
  assert.throws(() => validatePosMappings(a), /ISO date/);
});
test("duplicate contexts, held/customized applied rows and unsupported historical scopes fail before writes", () => {
  const a = artifact();
  a.items.push(structuredClone(a.items[0]!));
  assert.throws(() => validatePosMappings(a), /Duplicate POS item/);
  const b = artifact();
  b.items[0]!.identityHold = true;
  assert.throws(() => validatePosMappings(b), /Held/);
  const c = artifact();
  c.items[0]!.observationEvidence = {};
  assert.throws(() => validatePosMappings(c), /dated receipt evidence/);
  const d = artifact();
  d.mappings[0]!.scopeBasis = "captured_config_only";
  assert.throws(() => validatePosMappings(d), /real configuration capture/);
});
test("automatic identity requires exact ID/name, compatible menu role and supported size", () => {
  const a = artifact(),
    item = a.items[0]!,
    mapping = a.mappings[0]!;
  validateAutomaticPosTarget(item, mapping, target);
  assert.throws(
    () =>
      validateAutomaticPosTarget({ ...item, posId: "341" }, mapping, target),
    /ID\/name conflict/,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget({ ...item, role: "drink" }, mapping, target),
    /role\/type conflict/,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget({ ...item, size: "large" }, mapping, target),
    /size match/,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget(item, mapping, { ...target, kind: "prep" }),
    /role\/type conflict/,
  );
  assert.notEqual(
    normalizedPosName("1/2 Burger"),
    normalizedPosName("12 Burger"),
  );
});
test("direct configuration links require joined choice/canonical IDs, names, types and size agreement", () => {
  const a = artifact(),
    mapping = { ...a.mappings[0]!, method: "config_direct_link" as const };
  assert.throws(
    () =>
      validateAutomaticPosTarget(
        { ...a.items[0]!, posId: "341" },
        mapping,
        target,
      ),
    /matching choice IDs\/names/,
  );
  const direct = {
    ...a.items[0]!,
    posId: "341",
    raw: {
      choicePosId: "341",
      choiceName: "Personal Fries",
      canonicalMenuId: "81",
      choiceCanonicalMenuId: "81",
      canonicalMenuName: "Personal Fries",
      canonicalMenuType: "MENUITEM",
      canonicalMenuPk: "1790",
      choiceCanonicalMenuPk: "1790",
    },
  };
  validateAutomaticPosTarget(direct, mapping, target);
  assert.throws(
    () =>
      validateAutomaticPosTarget(
        {
          ...direct,
          raw: { ...direct.raw, canonicalMenuName: "Family Fries" },
        },
        mapping,
        target,
      ),
    /canonical menu IDs\/names\/types/,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget({ ...direct, size: "large" }, mapping, target),
    /size match/,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget(
        { ...direct, raw: { ...direct.raw, choiceCanonicalMenuPk: "9999" } },
        mapping,
        target,
      ),
    /canonical menu IDs\/names\/types/,
  );
  validateAutomaticPosTarget(
    { ...direct, raw: { ...direct.raw, canonicalMenuType: "RECIPEMOD" } },
    mapping,
    target,
  );
  assert.throws(
    () =>
      validateAutomaticPosTarget(
        {
          ...direct,
          name: "BYO Single Burger",
          role: "entree",
          raw: {
            ...direct.raw,
            choiceName: "BYO Single Burger",
            canonicalMenuName: "BYO Single Burger",
            canonicalMenuType: "RECIPEMOD",
          },
        },
        mapping,
        { ...target, name: "BYO Single Burger" },
      ),
    /canonical menu IDs\/names\/types/,
  );
  a.mappings[0]!.method = "config_direct_link";
  assert.throws(() => validatePosMappings(a), /real configuration capture/);
  a.inspectionStatus = "captured";
  a.capturedAt = "2026-10-27T18:00:00Z";
  a.items[0]!.observationEvidence.observedNames = {
    "Different historic item": 1,
  };
  assert.throws(() => validatePosMappings(a), /conflicting observed names/);
});
test("dry run validates against only the requested brand and never mutates tables", async () => {
  const db = database();
  const result = await importPosMappings(db.pool, inspect(), { apply: false });
  assert.equal(result.changed, 1);
  assert.equal(db.calls[0]!.sql, "BEGIN READ ONLY");
  assert.deepEqual(
    db.calls.find((x) => x.sql.startsWith("SELECT r.id"))!.args,
    ["mooyah", "mooyah_workbook"],
  );
  assert.equal(writes(db.calls).length, 0);
  assert.equal(db.calls.at(-1)!.sql, "COMMIT");
  assert.ok(db.released());
});
test("new source version and decision history save in one authorized staging transaction", async () => {
  const a = artifact();
  a.items[0]!.posId = "341";
  a.items[0]!.contextKey = "parent:424";
  a.items[0]!.parentPosId = "424";
  Object.assign(a.mappings[0]!, {
    posId: "341",
    contextKey: "parent:424",
    decision: "approved",
    method: "manual_review",
    evidence: { basis: "User accepted alias pending config verification" },
  });
  const db = database();
  const inspected = inspect(a);
  const result = await importPosMappings(db.pool, inspected, {
    apply: true,
    reviewerUserId: 7,
    environment,
  });
  assert.equal(result.changed, 1);
  assert.equal(db.calls[0]!.sql, "BEGIN READ WRITE");
  const save = db.calls.find((x) => x.sql.startsWith("WITH saved"))!;
  assert.match(
    save.sql,
    /INSERT INTO recipe_catalog\.pos_recipe_mapping_history/,
  );
  const saved = JSON.parse(save.args[1] as string)[0];
  assert.equal(saved.reviewed_by, 7);
  assert.equal(saved.version, 1);
  assert.equal(saved.review_source_sha256, inspected.artifactSha256);
  assert.equal(saved.definition_import_id, target.definition_import_id);
  assert.equal(db.calls.at(-1)!.sql, "COMMIT");
  assert.ok(
    !db.calls.some((x) =>
      /(?:INSERT|UPDATE|DELETE).*recipe_catalog\.(?:recipe_components|purchase_observations|ingredient_products)/.test(
        x.sql,
      ),
    ),
  );
});
test("unchanged imports are idempotent even with a stale exported version", async () => {
  const inspected = inspect();
  const db = database({
    oldImport: {
      id: "old",
      status: "active",
      content_sha256: inspected.catalogSha256,
    },
    previous: [previous()],
  });
  const result = await importPosMappings(db.pool, inspected, {
    apply: true,
    environment,
  });
  assert.equal(result.unchanged, 1);
  assert.equal(result.changed, 0);
  assert.equal(writes(db.calls).length, 0);
});
test("machine candidates cannot overwrite a person's saved review", async () => {
  const inspected = inspect();
  const db = database({
    oldImport: {
      id: "old",
      status: "active",
      content_sha256: inspected.catalogSha256,
    },
    previous: [
      previous(artifact(), {
        decision: "approved",
        method: "manual_review",
        reviewed_by: 7,
      }),
    ],
  });
  const result = await importPosMappings(db.pool, inspected, {
    apply: true,
    environment,
  });
  assert.equal(result.preservedHumanReviews, 1);
  assert.equal(writes(db.calls).length, 0);
});

test("a person's explicit Unsure revision is saved rather than mistaken for an unreviewed candidate", async () => {
  const a = artifact();
  Object.assign(a.mappings[0]!, {
    decision: "unresolved",
    method: "manual_review",
    notes: "Check the size",
    expectedVersion: 2,
  });
  const inspected = inspect(a);
  const db = database({
    oldImport: {
      id: "old",
      status: "active",
      content_sha256: inspected.catalogSha256,
    },
    previous: [
      previous(artifact(), {
        decision: "approved",
        method: "manual_review",
        reviewed_by: 7,
      }),
    ],
  });
  const result = await importPosMappings(db.pool, inspected, {
    apply: true,
    reviewerUserId: 7,
    environment,
  });
  assert.equal(result.changed, 1);
  assert.equal(result.preservedHumanReviews, 0);
  const saved = JSON.parse(
    db.calls.find((x) => x.sql.startsWith("WITH saved"))!.args[1] as string,
  )[0];
  assert.equal(saved.reviewed_by, 7);
  assert.equal(saved.decision, "unresolved");
  assert.equal(saved.version, 3);
});
test("changed stale reviews, missing cross-brand targets and source-version reuse fail before mutations", async () => {
  const inspected = inspect();
  const active = {
    id: "old",
    status: "active",
    content_sha256: inspected.catalogSha256,
  };
  const stale = database({
    oldImport: active,
    previous: [previous(artifact(), { notes: "Newer note" })],
  });
  await assert.rejects(
    importPosMappings(stale.pool, inspected, { apply: true, environment }),
    /Stale POS mapping/,
  );
  assert.equal(writes(stale.calls).length, 0);
  const missing = database({ targets: [] });
  await assert.rejects(
    importPosMappings(missing.pool, inspected, { apply: true, environment }),
    /No active mooyah recipe/,
  );
  assert.equal(writes(missing.calls).length, 0);
  const superseded = database({
    oldImport: { ...active, status: "superseded" },
  });
  await assert.rejects(
    importPosMappings(superseded.pool, inspected, { apply: true, environment }),
    /superseded POS source version/,
  );
  const changed = database({
    oldImport: { ...active, content_sha256: "b".repeat(64) },
  });
  await assert.rejects(
    importPosMappings(changed.pool, inspected, { apply: true, environment }),
    /Changed or superseded/,
  );
  const changedDefinition = database({
    oldImport: active,
    previous: [previous()],
    targets: [
      {
        ...target,
        definition_import_id: "33333333-3333-4333-8333-333333333333",
      },
    ],
  });
  await assert.rejects(
    importPosMappings(changedDefinition.pool, inspected, {
      apply: true,
      environment,
    }),
    /recipe definition changed/,
  );
  assert.equal(writes(changedDefinition.calls).length, 0);
});
test("audit failure rolls back the new catalog and every decision", async () => {
  const db = database({ failAudit: true });
  await assert.rejects(
    importPosMappings(db.pool, inspect(), { apply: true, environment }),
    /Audit insert failed/,
  );
  assert.equal(db.calls.at(-1)!.sql, "ROLLBACK");
  assert.equal(
    db.calls.some((x) => x.sql === "COMMIT"),
    false,
  );
  assert.ok(db.released());
});

test("human aliases still require an active admin and a menu target rather than a whole prep batch", async () => {
  const a = artifact();
  a.mappings[0]!.decision = "approved";
  a.mappings[0]!.method = "manual_review";
  const disabled = database({ actor: false });
  await assert.rejects(
    importPosMappings(disabled.pool, inspect(a), {
      apply: true,
      reviewerUserId: 7,
      environment,
    }),
    /active admin/,
  );
  assert.equal(writes(disabled.calls).length, 0);
  const prep = database({ targets: [{ ...target, kind: "prep" }] });
  await assert.rejects(
    importPosMappings(prep.pool, inspect(a), {
      apply: true,
      reviewerUserId: 7,
      environment,
    }),
    /menu recipe targets/,
  );
  assert.equal(writes(prep.calls).length, 0);
  a.mappings[0]!.evidence.manualReviewCsv = {
    selectedRecipeSourceId: "81",
    selectedRecipeName: "Family Fries",
  };
  const staleLabel = database();
  await assert.rejects(
    importPosMappings(staleLabel.pool, inspect(a), {
      apply: true,
      reviewerUserId: 7,
      environment,
    }),
    /ID\/name does not match/,
  );
  assert.equal(writes(staleLabel.calls).length, 0);
  a.mappings[0]!.evidence = {};
  const wrongRole = database({
    targets: [{ ...target, name: "BYO Single Burger" }],
  });
  await assert.rejects(
    importPosMappings(wrongRole.pool, inspect(a), {
      apply: true,
      reviewerUserId: 7,
      environment,
    }),
    /recipe role does not match/,
  );
  assert.equal(writes(wrongRole.calls).length, 0);
});
test("invalid data and production writes are rejected without acquiring a connection", async () => {
  const db = database();
  const inspected = inspect();
  inspected.artifact.items[0]!.raw.changed = true;
  await assert.rejects(
    importPosMappings(db.pool, inspected, { apply: true, environment }),
    /integrity mismatch/,
  );
  await assert.rejects(
    importPosMappings(db.pool, inspect(), {
      apply: true,
      environment: { ...environment, APP_PRODUCTION: "true" },
    }),
    /APP_PRODUCTION/,
  );
  const a = artifact();
  a.mappings[0]!.decision = "approved";
  a.mappings[0]!.method = "manual_review";
  await assert.rejects(
    importPosMappings(db.pool, inspect(a), { apply: true, environment }),
    /reviewer user ID/,
  );
  assert.equal(db.calls.length, 0);
});
test("POS import CLI defaults to preview and rejects malformed reviewer IDs", () => {
  assert.equal(
    parsePosMappingImportArgs(["--artifact-file", "review.json"]).apply,
    false,
  );
  assert.equal(
    parsePosMappingImportArgs([
      "--artifact-file",
      "review.json",
      "--reviewer-user-id",
      "7",
      "--apply",
    ]).reviewerUserId,
    7,
  );
  assert.throws(
    () =>
      parsePosMappingImportArgs([
        "--artifact-file",
        "review.json",
        "--reviewer-user-id",
        "0",
      ]),
    /positive integer/,
  );
  assert.throws(() => parsePosMappingImportArgs(["--apply"]), /artifact-file/);
  const withReviews = parsePosMappingImportArgs([
    "--artifact-file",
    "review.json",
    "--reviews-file",
    "decisions.csv",
    "--result-file",
    "result.json",
  ]);
  assert.ok(withReviews.reviewsFile?.endsWith("decisions.csv"));
  assert.ok(withReviews.resultFile?.endsWith("result.json"));
  assert.throws(
    () =>
      parsePosMappingImportArgs([
        "--artifact-file",
        "review.json",
        "--result-file",
        "review.json",
      ]),
    /overwrite an input/,
  );
});
