import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import {
  listCatalogPosRecipeMappings,
  posMappingAppliesToReceipt,
  type StoredPosRecipeMapping,
} from "./recipeCatalogPosMappings.repo";

const mapping: StoredPosRecipeMapping = {
  brandKey: "mooyah",
  sourceSystem: "plum",
  storeId: "402",
  posId: "341",
  name: "Personal Fries",
  itemType: "choice",
  role: "side",
  size: null,
  contextKey: "parent:424",
  parentPosId: "424",
  groupId: null,
  identityHold: false,
  observedFrom: "2026-03-01",
  observedThrough: "2026-10-19",
  observationEvidence: { source: "receipts.csv:42" },
  importId: "snapshot",
  sourceVersion: "receipt-observations-v1",
  inspectionStatus: "pending_access",
  capturedAt: null,
  recipeId: "recipe",
  recipeSourceId: "81",
  recipeName: "Personal Fries",
  definitionImportId: "definition",
  definitionCurrent: true,
  decision: "approved",
  method: "manual_review",
  scopeBasis: "observed_receipts",
  evidence: {},
  notes: "User accepted alias",
  version: 1,
  reviewedBy: 7,
  reviewedAt: "2026-10-27T20:00:00Z",
  reviewSourceSha256: "a".repeat(64),
};
const receipt = {
  brandKey: "mooyah",
  sourceSystem: "plum",
  storeId: "402",
  posId: "341",
  name: "Personal Fries",
  role: "side" as const,
  contextKey: "parent:424",
  businessDate: "2026-06-01",
};
test("approved observed aliases apply only to the same dated receipt role/context/name", () => {
  assert.equal(posMappingAppliesToReceipt(mapping, receipt), true);
  assert.equal(
    posMappingAppliesToReceipt(mapping, { ...receipt, storeId: "42" }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      brandKey: "dunn_brothers",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      sourceSystem: "other_pos",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      contextKey: "parent:936",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, { ...receipt, role: "drink" }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, { ...receipt, name: "Family Fries" }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      businessDate: "2025-06-01",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      businessDate: "2026-10-20",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(mapping, {
      ...receipt,
      businessDate: "2026-06-31",
    }),
    false,
  );
});
test("current configuration does not prove March identity and remains separate from receipt bounds", () => {
  const current = {
    ...mapping,
    scopeBasis: "captured_config_only" as const,
    inspectionStatus: "captured" as const,
    capturedAt: "2026-10-27T18:00:00Z",
  };
  assert.equal(posMappingAppliesToReceipt(current, receipt), false);
  assert.equal(
    posMappingAppliesToReceipt(current, {
      ...receipt,
      businessDate: "2026-10-27",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(current, {
      ...receipt,
      businessDate: "2026-10-27",
      occurredAt: "2026-10-27T19:00:00Z",
    }),
    true,
  );
  assert.equal(
    posMappingAppliesToReceipt(current, {
      ...receipt,
      businessDate: "2026-10-27",
      occurredAt: "2026-10-27T17:00:00Z",
    }),
    false,
  );
  assert.equal(
    posMappingAppliesToReceipt(current, {
      ...receipt,
      businessDate: "2026-10-28",
    }),
    true,
  );
  assert.equal(
    posMappingAppliesToReceipt(
      { ...current, inspectionStatus: "pending_access", capturedAt: null },
      { ...receipt, businessDate: "2026-10-27" },
    ),
    false,
  );
});
test("held IDs, unreviewed/rejected targets, stale recipe definitions and toppings never apply", () => {
  for (const changed of [
    { identityHold: true },
    { decision: "unresolved" },
    { decision: "rejected" },
    { definitionCurrent: false },
    { recipeId: null },
    { role: "customization" },
  ])
    assert.equal(
      posMappingAppliesToReceipt(
        { ...mapping, ...changed } as StoredPosRecipeMapping,
        receipt,
      ),
      false,
    );
  assert.equal(
    posMappingAppliesToReceipt(
      { ...mapping, size: "personal" },
      { ...receipt, size: "family" },
    ),
    false,
  );
});
test("repository scopes every lookup and foreign join by brand, store, source and active version", async () => {
  const pool = {
    async query(sql: string, values: unknown[]) {
      assert.deepEqual(values, [
        "mooyah",
        "plum",
        "402",
        "receipt-observations-v1",
      ]);
      assert.match(
        sql,
        /imported\.brand_key=\$1 AND imported\.source_system=\$2 AND imported\.store_id=\$3/,
      );
      assert.match(sql, /imported\.status='active'/);
      assert.match(sql, /imported\.source_version=\$4/);
      assert.match(sql, /recipe\.brand_key=mapping\.brand_key/);
      assert.match(
        sql,
        /recipe\.source_import_id=mapping\.definition_import_id/,
      );
      return { rows: [mapping] };
    },
  } as unknown as Pick<Pool, "query">;
  assert.deepEqual(
    await listCatalogPosRecipeMappings(pool, {
      brandKey: "mooyah",
      sourceSystem: "plum",
      storeId: "402",
      sourceVersion: "receipt-observations-v1",
    }),
    [mapping],
  );
});
