import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { canonicalJson } from "../imports/importCatalog";
import {
  posCatalogSnapshot,
  type PosCatalogItem,
  type PosMappingsArtifact,
} from "./importPosMappings";
import {
  applyPosMappingReviewCsv,
  parsePosMappingReviewCsv,
  POS_MAPPING_REVIEW_COLUMNS,
  type PosMappingReviewCsvRow,
} from "./posRecipeReviewTransform";

function baseline(): PosMappingsArtifact {
  const items: PosCatalogItem[] = ["root", "parent:424", "parent:425"].map(
    (contextKey, index) => ({
      posId: index === 0 ? "5" : "341",
      name: index === 0 ? "BYO Single Burger" : "Personal Fries",
      itemType: index === 0 ? "root_sale" : "selected_choice",
      role: index === 0 ? "entree" : "side",
      size: null,
      contextKey,
      parentPosId: index === 0 ? null : String(423 + index),
      groupId: null,
      identityHold: false,
      observedFrom: "2026-03-01",
      observedThrough: "2026-10-19",
      observationEvidence: {
        observedNames: {
          [index === 0 ? "BYO Single Burger" : "Personal Fries"]: index + 1,
        },
        rows: index + 1,
        signedQuantity: String(index + 1),
      },
      raw: { original: true },
    }),
  );
  return {
    schemaVersion: 1,
    brandKey: "mooyah",
    sourceSystem: "plum",
    storeId: "402",
    sourceVersion: "observed-v1",
    recipeSourceSystem: "mooyah_workbook",
    inspectionStatus: "pending_access",
    capturedAt: null,
    sourceFiles: [{ filename: "receipts.csv", sha256: "a".repeat(64) }],
    generatedAt: "2026-10-27T12:00:00Z",
    recipeDefinitionHash: "b".repeat(64),
    policy: { toppingsDeferred: true },
    items,
    mappings: items.map((item, index) => ({
      posId: item.posId,
      role: item.role,
      contextKey: item.contextKey,
      recipeSourceId: index === 0 ? "5" : "81",
      decision: index === 0 ? "auto_exact" : "unresolved",
      method: index === 0 ? "exact_id_name_role" : "candidate",
      scopeBasis: "observed_receipts",
      notes: "",
      evidence: {
        reviewGroupId: index === 0 ? "pos-burger" : "pos-fries",
        type:
          index === 0 ? "Same ID and exact name" : "Exact name; different IDs",
        sourceRef: "receipts.csv",
        candidateRecipeSourceIds: [index === 0 ? "5" : "81"],
      },
      expectedVersion: index,
    })),
  };
}
function reviewRows(a = baseline()): PosMappingReviewCsvRow[] {
  const catalogHash = createHash("sha256")
    .update(canonicalJson(posCatalogSnapshot(a)))
    .digest("hex");
  return a.mappings.map((mapping) => {
    const item = a.items.find(
      (item) =>
        item.posId === mapping.posId &&
        item.role === mapping.role &&
        item.contextKey === mapping.contextKey,
    )!;
    return {
      Brand: a.brandKey,
      "Source system": a.sourceSystem,
      "Store ID": a.storeId,
      "Source version": a.sourceVersion,
      "Recipe source system": a.recipeSourceSystem,
      "Catalog hash": catalogHash,
      "Review ID": String(mapping.evidence.reviewGroupId),
      "POS ID": mapping.posId,
      Item: item.name,
      Role: item.role,
      Context: item.contextKey,
      "Parent POS ID": item.parentPosId ?? "",
      "Recipe ID": mapping.recipeSourceId ?? "",
      Recipe: item.name,
      Evidence: String(mapping.evidence.type ?? ""),
      "Current mapping": mapping.decision,
      Method: mapping.method,
      "Your review": "Not reviewed",
      "Your notes": "",
      "Expected version": String(mapping.expectedVersion),
      "Observed from": item.observedFrom ?? "",
      "Observed through": item.observedThrough ?? "",
      "Identity hold": String(item.identityHold),
      Exception: "true",
      "Receipt rows": String(item.observationEvidence.rows ?? ""),
      "Signed quantity": String(item.observationEvidence.signedQuantity ?? ""),
      "Scope basis": mapping.scopeBasis,
    };
  });
}
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
function csv(
  rows: PosMappingReviewCsvRow[],
  columns = [...POS_MAPPING_REVIEW_COLUMNS],
) {
  return (
    "\uFEFF" +
    [columns, ...rows.map((row) => columns.map((column) => row[column]))]
      .map((row) => row.map(quote).join(","))
      .join("\r\n") +
    "\r\n"
  );
}
function decide(
  rows: PosMappingReviewCsvRow[],
  label: string,
  recipe = "81",
  notes = "",
) {
  for (const row of rows.filter((row) => row["Review ID"] === "pos-fries")) {
    row["Your review"] = label;
    row["Recipe ID"] = recipe;
    row["Your notes"] = notes;
  }
  return rows;
}

test("one group review applies every original parent context and preserves provenance and versions", () => {
  const a = baseline(),
    before = structuredClone(a),
    notes = 'Checked both choices, including "fries".\nKeep this mapping.',
    bytes = csv(decide(reviewRows(a), "Good", "81", notes)),
    result = applyPosMappingReviewCsv(a, bytes, { filename: "reviewed.csv" });
  assert.deepEqual(a, before);
  assert.deepEqual(result.artifact.items, before.items);
  assert.deepEqual(posCatalogSnapshot(result.artifact), posCatalogSnapshot(a));
  assert.deepEqual(result.artifact.mappings[0], a.mappings[0]);
  for (const [index, mapping] of result.artifact.mappings.entries()) {
    if (!index) continue;
    assert.equal(mapping.decision, "approved");
    assert.equal(mapping.method, "manual_review");
    assert.equal(mapping.recipeSourceId, "81");
    assert.equal(mapping.expectedVersion, index);
    assert.equal(mapping.notes, notes);
    assert.equal(mapping.evidence.sourceRef, "receipts.csv");
    assert.deepEqual(mapping.evidence.candidateRecipeSourceIds, ["81"]);
    const review = mapping.evidence.manualReviewCsv as Record<string, unknown>;
    assert.equal(
      review.sha256,
      createHash("sha256").update(bytes).digest("hex"),
    );
    assert.equal(review.filename, "reviewed.csv");
    assert.equal(review.reviewGroupId, "pos-fries");
    assert.equal(review.selectedRecipeSourceId, "81");
    assert.equal(review.selectedRecipeName, "Personal Fries");
    assert.equal(review.previousMethod, "candidate");
  }
  assert.deepEqual(result.summary, {
    csvRows: 3,
    reviewedGroups: 1,
    approvedGroups: 1,
    rejectedGroups: 0,
    unresolvedGroups: 0,
    notReviewedGroups: 1,
    changedMappings: 2,
    preservedMappings: 1,
  });
});

test("Not reviewed preserves existing approvals, targets, notes and evidence exactly", () => {
  const a = baseline();
  for (const mapping of a.mappings.slice(1)) {
    mapping.decision = "approved";
    mapping.method = "manual_review";
    mapping.notes = "Already accepted by user";
  }
  const rows = decide(reviewRows(a), "Not reviewed", "92", "Unsubmitted note"),
    result = applyPosMappingReviewCsv(a, csv(rows));
  assert.deepEqual(result.artifact, a);
  assert.equal(result.summary.changedMappings, 0);
});

test("Wrong/Reject and Unsure are manual decisions and never automatic approvals", () => {
  for (const [label, expected] of [
    ["Wrong", "rejected"],
    ["Reject", "rejected"],
    ["Unsure", "unresolved"],
    ["Approve", "approved"],
  ]) {
    const result = applyPosMappingReviewCsv(
      baseline(),
      csv(decide(reviewRows(), label!, "92", "Please review this size")),
    );
    for (const mapping of result.artifact.mappings.slice(1)) {
      assert.equal(mapping.decision, expected);
      assert.equal(mapping.method, "manual_review");
      assert.equal(mapping.recipeSourceId, "92");
      assert.equal(mapping.notes, "Please review this size");
    }
  }
});

test("a filtered file may omit whole groups, while duplicate or partial groups fail", () => {
  const a = baseline(),
    rows = decide(reviewRows(a).slice(1), "Good");
  assert.equal(
    applyPosMappingReviewCsv(a, csv(rows)).summary.changedMappings,
    2,
  );
  assert.throws(
    () => applyPosMappingReviewCsv(a, csv(rows.slice(0, 1))),
    /missing original POS contexts/,
  );
  assert.throws(
    () => applyPosMappingReviewCsv(a, csv([...rows, rows[0]!])),
    /duplicate POS context/,
  );
  assert.deepEqual(applyPosMappingReviewCsv(a, csv([])).artifact, a);
});

test("tampered or stale scope, source identity, group, evidence or version fails closed", () => {
  for (const column of [
    "Brand",
    "Source system",
    "Store ID",
    "Source version",
    "Recipe source system",
    "Catalog hash",
    "Review ID",
    "Item",
    "Parent POS ID",
    "Evidence",
    "Current mapping",
    "Method",
    "Expected version",
    "Observed from",
    "Observed through",
    "Identity hold",
    "Receipt rows",
    "Signed quantity",
    "Scope basis",
  ] as const) {
    const rows = reviewRows();
    rows[0]![column] += " changed";
    assert.throws(
      () => applyPosMappingReviewCsv(baseline(), csv(rows)),
      /stale or changed/,
      column,
    );
  }
  for (const column of ["POS ID", "Role", "Context"] as const) {
    const rows = reviewRows();
    rows[0]![column] += " unknown";
    assert.throws(
      () => applyPosMappingReviewCsv(baseline(), csv(rows)),
      /unknown POS context/,
      column,
    );
  }
});

test("all contexts of a UI group must have the same explicit choice, decision and notes", () => {
  for (const column of [
    "Recipe ID",
    "Recipe",
    "Your review",
    "Your notes",
  ] as const) {
    const rows = decide(reviewRows(), "Good");
    rows[2]![column] = column === "Your review" ? "Wrong" : "different";
    assert.throws(
      () => applyPosMappingReviewCsv(baseline(), csv(rows)),
      /conflicting target, decision or notes/,
    );
  }
  const a = baseline();
  a.mappings[2]!.evidence.sourceRef = "different.csv";
  assert.throws(
    () => applyPosMappingReviewCsv(a, csv(reviewRows(a))),
    /different mapping evidence or identities/,
  );
});

test("unknown labels, missing approval target and held identities cannot become approved", () => {
  for (const label of ["", "Yes", "Existing match", "auto_exact"]) {
    assert.throws(
      () =>
        applyPosMappingReviewCsv(baseline(), csv(decide(reviewRows(), label))),
      /Unrecognized review decision/,
    );
  }
  assert.throws(
    () =>
      applyPosMappingReviewCsv(
        baseline(),
        csv(decide(reviewRows(), "Good", "")),
      ),
    /approval requires a recipe ID/,
  );
  const withoutName = decide(reviewRows(), "Good");
  for (const row of withoutName.slice(1)) row.Recipe = "";
  assert.throws(
    () => applyPosMappingReviewCsv(baseline(), csv(withoutName)),
    /invalid or missing recipe name/,
  );
  const a = baseline();
  a.items[1]!.identityHold = true;
  a.items[2]!.identityHold = true;
  assert.throws(
    () => applyPosMappingReviewCsv(a, csv(decide(reviewRows(a), "Good"))),
    /Held, customized or missing-target/,
  );
  assert.equal(
    applyPosMappingReviewCsv(a, csv(decide(reviewRows(a), "Unsure", "")))
      .artifact.mappings[1]!.decision,
    "unresolved",
  );
});

test("unchanged explicit manual decisions preserve the previous evidence and do not add revisions", () => {
  const a = baseline();
  for (const mapping of a.mappings.slice(1)) {
    mapping.decision = "approved";
    mapping.method = "manual_review";
  }
  const result = applyPosMappingReviewCsv(
    a,
    csv(decide(reviewRows(a), "Good")),
  );
  assert.deepEqual(result.artifact, a);
  assert.equal(result.summary.changedMappings, 0);
});

test("a subsequent review of contexts with different versions retains a stable group", () => {
  const first = applyPosMappingReviewCsv(
    baseline(),
    csv(decide(reviewRows(), "Good")),
  ).artifact;
  assert.notEqual(
    (first.mappings[1]!.evidence.manualReviewCsv as Record<string, unknown>)
      .expectedVersion,
    (first.mappings[2]!.evidence.manualReviewCsv as Record<string, unknown>)
      .expectedVersion,
  );
  const second = applyPosMappingReviewCsv(
    first,
    csv(decide(reviewRows(first), "Good")),
  );
  assert.deepEqual(second.artifact, first);
  assert.equal(second.summary.changedMappings, 0);
});

test("grouped direct-FK review retains each original parent and date evidence", () => {
  const a = baseline();
  a.inspectionStatus = "captured";
  a.capturedAt = "2026-10-27T18:00:00Z";
  for (const [index, item] of a.items.entries()) {
    if (!index) continue;
    item.observedFrom = index === 1 ? "2026-03-01" : "2026-05-01";
    item.observedThrough = index === 1 ? "2026-10-01" : "2026-10-19";
    item.raw = {
      choicePosId: "341",
      choiceName: "Personal Fries",
      canonicalMenuId: "81",
      canonicalMenuName: "Personal Fries",
      canonicalMenuType: "MENUITEM",
      choiceCanonicalMenuId: "81",
      canonicalMenuPk: "1790",
      choiceCanonicalMenuPk: "1790",
      sourceRef: "forced_question_340.json#/fqItemArray/0",
    };
    const mapping = a.mappings[index]!;
    mapping.decision = "auto_exact";
    mapping.method = "config_direct_link";
    mapping.evidence = {
      ...mapping.evidence,
      sourceRef: item.raw.sourceRef,
      receiptJoinBasis: {
        choicePosId: item.posId,
        observedName: item.name,
        observedParentPosId: item.parentPosId,
        observedFrom: item.observedFrom,
        observedThrough: item.observedThrough,
      },
    };
  }
  const result = applyPosMappingReviewCsv(
    a,
    csv(decide(reviewRows(a), "Good")),
  );
  assert.equal(result.summary.changedMappings, 2);
  for (const [index, mapping] of result.artifact.mappings.entries())
    assert.deepEqual(
      mapping.evidence.receiptJoinBasis,
      a.mappings[index]!.evidence.receiptJoinBasis,
    );
  const badContext = structuredClone(a);
  (
    badContext.mappings[1]!.evidence.receiptJoinBasis as Record<string, unknown>
  ).observedParentPosId = "different-parent";
  assert.throws(
    () => applyPosMappingReviewCsv(badContext, csv(reviewRows(badContext))),
    /receiptJoinBasis disagrees with its original POS context/,
  );
  const badFk = structuredClone(a);
  badFk.items[2]!.raw.canonicalMenuPk = "different-pk";
  assert.throws(
    () => applyPosMappingReviewCsv(badFk, csv(reviewRows(badFk))),
    /different mapping evidence or identities/,
  );
});

test("CSV parsing retains quoted commas, multiline notes, escaped quotes and leading-zero IDs", () => {
  const rows = reviewRows();
  rows[0]!["Recipe ID"] = "0005";
  rows[0]!["Your notes"] = 'First, keep "quotes".\r\nSecond line.';
  const text = csv(rows);
  assert.deepEqual(parsePosMappingReviewCsv(text), rows);
  assert.deepEqual(
    parsePosMappingReviewCsv(
      text.replace(/\uFEFF/, "").replaceAll("\r\n", "\n"),
    )[0]!["Recipe ID"],
    "0005",
  );
  assert.deepEqual(
    parsePosMappingReviewCsv(
      csv(rows, [...POS_MAPPING_REVIEW_COLUMNS].reverse()),
    ),
    rows,
  );
  assert.throws(
    () => parsePosMappingReviewCsv('"Brand'),
    /unclosed quoted cell/,
  );
  assert.throws(
    () => parsePosMappingReviewCsv('"Brand"x'),
    /text after closing quote/,
  );
  assert.throws(() => parsePosMappingReviewCsv('Br"and'), /unexpected quote/);
  assert.throws(
    () => parsePosMappingReviewCsv("Brand,Brand\nmooyah,mooyah"),
    /missing, duplicate or unrecognized/,
  );
  assert.throws(
    () => parsePosMappingReviewCsv(csv(rows) + '"short"\r\n'),
    /wrong column count/,
  );
});
