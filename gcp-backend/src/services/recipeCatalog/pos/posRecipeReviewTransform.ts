import { createHash } from "node:crypto";
import { canonicalJson } from "../imports/importCatalog";
import {
  normalizedPosName,
  posCatalogSnapshot,
  posItemKey,
  validatePosMappings,
  type PosCatalogItem,
  type PosMapping,
  type PosMappingDecision,
  type PosMappingsArtifact,
} from "./importPosMappings";

export const POS_MAPPING_REVIEW_COLUMNS = [
  "Brand",
  "Source system",
  "Store ID",
  "Source version",
  "Recipe source system",
  "Catalog hash",
  "Review ID",
  "POS ID",
  "Item",
  "Role",
  "Context",
  "Parent POS ID",
  "Recipe ID",
  "Recipe",
  "Evidence",
  "Current mapping",
  "Method",
  "Your review",
  "Your notes",
  "Expected version",
  "Observed from",
  "Observed through",
  "Identity hold",
  "Exception",
  "Receipt rows",
  "Signed quantity",
  "Scope basis",
] as const;

export type PosMappingReviewCsvRow = Record<
  (typeof POS_MAPPING_REVIEW_COLUMNS)[number],
  string
>;
export type PosMappingReviewSummary = {
  csvRows: number;
  reviewedGroups: number;
  approvedGroups: number;
  rejectedGroups: number;
  unresolvedGroups: number;
  notReviewedGroups: number;
  changedMappings: number;
  preservedMappings: number;
};

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const hasControlCharacter = (text: string) =>
  [...text].some((character) => character.charCodeAt(0) < 32);

/** Read quoted CSV, including BOM, CRLF and multiline notes, without coercing IDs. */
export function parsePosMappingReviewCsv(
  csv: string,
): PosMappingReviewCsvRow[] {
  if (typeof csv !== "string") throw new Error("Review CSV must be text");
  const input = csv.replace(/^\uFEFF/, "");
  const matrix: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    closedQuote = false,
    started = false;
  const finishCell = () => {
    row.push(cell);
    cell = "";
    quoted = false;
    closedQuote = false;
    started = false;
  };
  const finishRow = () => {
    finishCell();
    if (row.length !== 1 || row[0] !== "") matrix.push(row);
    row = [];
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else cell += char;
    } else if (char === ",") finishCell();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      finishRow();
    } else if (char === '"') {
      if (started || closedQuote)
        throw new Error("Malformed review CSV: unexpected quote");
      started = true;
      quoted = true;
    } else {
      if (closedQuote)
        throw new Error("Malformed review CSV: text after closing quote");
      started = true;
      cell += char;
    }
  }
  if (quoted) throw new Error("Malformed review CSV: unclosed quoted cell");
  if (row.length || cell || started || closedQuote) finishRow();
  const headers = matrix.shift();
  if (
    !headers ||
    headers.length !== POS_MAPPING_REVIEW_COLUMNS.length ||
    new Set(headers).size !== headers.length ||
    POS_MAPPING_REVIEW_COLUMNS.some((name) => !headers.includes(name))
  )
    throw new Error(
      "Review CSV has missing, duplicate or unrecognized columns",
    );
  return matrix.map((values, index) => {
    if (values.length !== headers.length)
      throw new Error(`Review CSV row ${index + 2} has the wrong column count`);
    return Object.fromEntries(
      headers.map((header, column) => [header, values[column]!]),
    ) as PosMappingReviewCsvRow;
  });
}

// The standalone exporter prefixes spreadsheet formula-looking values with '.
function protectedCell(value: string) {
  return /^\s*[=+@]/.test(value) || /^\s*-(?!\d+(?:\.\d+)?\s*$)/.test(value)
    ? "'" + value
    : value;
}
function requireOriginal(
  row: PosMappingReviewCsvRow,
  column: keyof PosMappingReviewCsvRow,
  original: unknown,
  rowNumber: number,
) {
  const expected = String(original ?? ""),
    actual = row[column];
  if (actual !== expected && actual !== protectedCell(expected))
    throw new Error(`Review CSV row ${rowNumber}: stale or changed ${column}`);
}

type Entry = { item: PosCatalogItem; mapping: PosMapping };
function receiptJoinBasis(entry: Entry) {
  const basis = entry.mapping.evidence.receiptJoinBasis;
  if (basis === undefined) return null;
  if (!basis || typeof basis !== "object" || Array.isArray(basis))
    throw new Error("Baseline receiptJoinBasis must be an object");
  const receipt = basis as Record<string, unknown>,
    item = entry.item;
  if (
    receipt.choicePosId !== item.posId ||
    typeof receipt.observedName !== "string" ||
    normalizedPosName(receipt.observedName) !== normalizedPosName(item.name) ||
    receipt.observedParentPosId !== item.parentPosId ||
    receipt.observedFrom !== item.observedFrom ||
    receipt.observedThrough !== item.observedThrough
  )
    throw new Error(
      `Baseline receiptJoinBasis disagrees with its original POS context: ${posItemKey(item)}`,
    );
  return receipt;
}
function groupSignature({ item, mapping }: Entry) {
  const evidence = { ...mapping.evidence };
  const receipt = receiptJoinBasis({ item, mapping });
  if (receipt) {
    const sharedReceipt = {
      ...receipt,
      observedName: normalizedPosName(String(receipt.observedName)),
    } as Record<string, unknown>;
    delete sharedReceipt.observedParentPosId;
    delete sharedReceipt.observedFrom;
    delete sharedReceipt.observedThrough;
    evidence.receiptJoinBasis = sharedReceipt;
  }
  if (
    evidence.manualReviewCsv &&
    typeof evidence.manualReviewCsv === "object" &&
    !Array.isArray(evidence.manualReviewCsv)
  ) {
    const review = {
      ...(evidence.manualReviewCsv as Record<string, unknown>),
    };
    // Review versions belong to individual parent contexts; their source
    // evidence and review decision can still be identical within one UI group.
    delete review.expectedVersion;
    evidence.manualReviewCsv = review;
  }
  return canonicalJson({
    posId: item.posId,
    role: item.role,
    name: normalizedPosName(item.name),
    size: item.size,
    identityHold: item.identityHold,
    recipeSourceId: mapping.recipeSourceId,
    decision: mapping.decision,
    method: mapping.method,
    scopeBasis: mapping.scopeBasis,
    notes: mapping.notes,
    directLinkIdentity: Object.fromEntries(
      [
        "choicePosId",
        "choiceName",
        "canonicalMenuId",
        "canonicalMenuName",
        "canonicalMenuType",
        "choiceCanonicalMenuId",
        "canonicalMenuPk",
        "choiceCanonicalMenuPk",
        "sourceRef",
      ]
        .filter((key) => Object.hasOwn(item.raw, key))
        .map((key) => [key, item.raw[key]]),
    ),
    evidence,
  });
}
function reviewDecision(label: string): PosMappingDecision | null {
  switch (label.trim().toLowerCase()) {
    case "good":
    case "approve":
      return "approved";
    case "wrong":
    case "reject":
      return "rejected";
    case "unsure":
      return "unresolved";
    case "not reviewed":
      return null;
    default:
      throw new Error(
        "Unrecognized review decision; choose Good, Wrong, Unsure or Not reviewed",
      );
  }
}

/**
 * Apply explicit reviews to a trusted baseline. No IO or database changes occur.
 * A filtered export may omit whole groups; included groups must be complete.
 * Catalog sources and optimistic-lock versions stay unchanged. The DB importer
 * still validates target recipe IDs and requires an actor for manual decisions.
 */
export function applyPosMappingReviewCsv(
  input: PosMappingsArtifact,
  csvText: string,
  options: { filename?: string } = {},
): {
  artifact: PosMappingsArtifact;
  csvSha256: string;
  catalogSha256: string;
  summary: PosMappingReviewSummary;
} {
  const baseline = validatePosMappings(input),
    rows = parsePosMappingReviewCsv(csvText),
    csvSha256 = sha(csvText),
    catalogSha256 = sha(canonicalJson(posCatalogSnapshot(baseline))),
    filename = options.filename ?? "review.csv";
  if (
    !filename.trim() ||
    filename.length > 4000 ||
    hasControlCharacter(filename)
  )
    throw new Error(
      "Review filename must be nonempty text without control characters",
    );
  const byKey = new Map<string, Entry>(),
    baselineGroups = new Map<string, Entry[]>();
  const items = new Map(baseline.items.map((item) => [posItemKey(item), item]));
  for (const mapping of baseline.mappings) {
    const key = posItemKey(mapping),
      entry = { item: items.get(key)!, mapping },
      id = mapping.evidence.reviewGroupId;
    if (typeof id !== "string" || !id.trim() || hasControlCharacter(id))
      throw new Error(`Baseline mapping ${key} has no valid reviewGroupId`);
    byKey.set(key, entry);
    const group = baselineGroups.get(id) ?? [],
      signature = groupSignature(entry);
    if (group.length && groupSignature(group[0]!) !== signature)
      throw new Error(
        `Baseline review group ${id} combines different mapping evidence or identities`,
      );
    group.push(entry);
    baselineGroups.set(id, group);
  }

  const metadata: Partial<Record<keyof PosMappingReviewCsvRow, string>> = {
    Brand: baseline.brandKey,
    "Source system": baseline.sourceSystem,
    "Store ID": baseline.storeId,
    "Source version": baseline.sourceVersion,
    "Recipe source system": baseline.recipeSourceSystem,
    "Catalog hash": catalogSha256,
  };
  const includedGroups = new Map<
    string,
    { rows: PosMappingReviewCsvRow[]; entries: Entry[] }
  >();
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    for (const [column, expected] of Object.entries(metadata))
      requireOriginal(
        row,
        column as keyof PosMappingReviewCsvRow,
        expected,
        rowNumber,
      );
    const key = posItemKey({
        posId: row["POS ID"],
        role: row.Role as PosCatalogItem["role"],
        contextKey: row.Context,
      }),
      entry = byKey.get(key);
    if (!entry)
      throw new Error(`Review CSV row ${rowNumber}: unknown POS context`);
    if (seen.has(key))
      throw new Error(`Review CSV row ${rowNumber}: duplicate POS context`);
    seen.add(key);
    const { item, mapping } = entry;
    const original: Partial<Record<keyof PosMappingReviewCsvRow, unknown>> = {
      "Review ID": mapping.evidence.reviewGroupId,
      Item: item.name,
      "Parent POS ID": item.parentPosId,
      Evidence: mapping.evidence.type,
      "Current mapping": mapping.decision,
      Method: mapping.method,
      "Expected version": mapping.expectedVersion,
      "Observed from": item.observedFrom,
      "Observed through": item.observedThrough,
      "Identity hold": item.identityHold,
      "Receipt rows": item.observationEvidence.rows,
      "Signed quantity": item.observationEvidence.signedQuantity,
      "Scope basis": mapping.scopeBasis,
    };
    for (const [column, expected] of Object.entries(original))
      requireOriginal(
        row,
        column as keyof PosMappingReviewCsvRow,
        expected,
        rowNumber,
      );
    // These are the only user-editable values used to change a mapping.
    reviewDecision(row["Your review"]);
    if (row["Your notes"].length > 4000 || row["Your notes"].includes("\0"))
      throw new Error(`Review CSV row ${rowNumber}: invalid review notes`);
    const id = row["Review ID"],
      group = includedGroups.get(id) ?? { rows: [], entries: [] };
    group.rows.push(row);
    group.entries.push(entry);
    includedGroups.set(id, group);
  }

  const replacements = new Map<string, PosMapping>();
  const summary: PosMappingReviewSummary = {
    csvRows: rows.length,
    reviewedGroups: 0,
    approvedGroups: 0,
    rejectedGroups: 0,
    unresolvedGroups: 0,
    notReviewedGroups: 0,
    changedMappings: 0,
    preservedMappings: baseline.mappings.length,
  };
  for (const [id, group] of includedGroups) {
    if (group.entries.length !== baselineGroups.get(id)!.length)
      throw new Error(`Review group ${id} is missing original POS contexts`);
    const first = group.rows[0]!,
      label = first["Your review"].trim(),
      decision = reviewDecision(label),
      recipeSourceId = first["Recipe ID"].trim() || null,
      recipeName = first.Recipe.trim(),
      notes = first["Your notes"];
    for (const row of group.rows) {
      if (
        row["Your review"].trim().toLowerCase() !== label.toLowerCase() ||
        (row["Recipe ID"].trim() || null) !== recipeSourceId ||
        row.Recipe.trim() !== recipeName ||
        row["Your notes"] !== notes
      )
        throw new Error(
          `Review group ${id} has conflicting target, decision or notes`,
        );
    }
    if (decision === null) {
      summary.notReviewedGroups++;
      continue;
    }
    if (
      recipeSourceId &&
      (recipeSourceId.length > 1000 || hasControlCharacter(recipeSourceId))
    )
      throw new Error(`Review group ${id} has an invalid target recipe ID`);
    if (decision === "approved" && !recipeSourceId)
      throw new Error(`Review group ${id}: approval requires a recipe ID`);
    if (
      recipeName.length > 1000 ||
      hasControlCharacter(recipeName) ||
      (decision === "approved" && !recipeName)
    )
      throw new Error(`Review group ${id}: invalid or missing recipe name`);
    summary.reviewedGroups++;
    if (decision === "approved") summary.approvedGroups++;
    else if (decision === "rejected") summary.rejectedGroups++;
    else summary.unresolvedGroups++;
    for (const { mapping } of group.entries) {
      // Unchanged explicit decisions do not generate a new audit revision merely
      // because an already-reviewed page was downloaded again.
      if (
        mapping.decision === decision &&
        mapping.method === "manual_review" &&
        mapping.recipeSourceId === recipeSourceId &&
        mapping.notes === notes
      )
        continue;
      replacements.set(posItemKey(mapping), {
        ...mapping,
        recipeSourceId,
        decision,
        method: "manual_review",
        notes,
        evidence: {
          ...mapping.evidence,
          manualReviewCsv: {
            sha256: csvSha256,
            filename,
            reviewGroupId: id,
            label,
            selectedRecipeSourceId: recipeSourceId,
            selectedRecipeName: recipeName || null,
            previousRecipeSourceId: mapping.recipeSourceId,
            previousDecision: mapping.decision,
            previousMethod: mapping.method,
            expectedVersion: mapping.expectedVersion,
          },
        },
      });
    }
  }
  const artifact = structuredClone(baseline);
  artifact.mappings = artifact.mappings.map((mapping) => {
    const replacement = replacements.get(posItemKey(mapping));
    return replacement ? structuredClone(replacement) : mapping;
  });
  validatePosMappings(artifact);
  summary.changedMappings = replacements.size;
  summary.preservedMappings -= replacements.size;
  return { artifact, csvSha256, catalogSha256, summary };
}
