import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import {
  assertCatalogImportEnvironment,
  canonicalJson,
  catalogId,
} from "../imports/importCatalog";

export type PosRole =
  | "entree"
  | "combo"
  | "side"
  | "drink"
  | "other"
  | "customization";
export type PosMappingDecision =
  | "auto_exact"
  | "approved"
  | "rejected"
  | "unresolved";
export type PosMappingMethod =
  | "exact_id_name_role"
  | "config_direct_link"
  | "manual_review"
  | "candidate";
export type PosMappingScope = "captured_config_only" | "observed_receipts";
export type PosCatalogItem = {
  posId: string;
  name: string;
  itemType: string;
  role: PosRole;
  size: string | null;
  contextKey: string;
  parentPosId: string | null;
  groupId: string | null;
  identityHold: boolean;
  observedFrom: string | null;
  observedThrough: string | null;
  observationEvidence: Record<string, unknown>;
  raw: Record<string, unknown>;
};
export type PosMapping = {
  posId: string;
  role: PosRole;
  contextKey: string;
  recipeSourceId: string | null;
  decision: PosMappingDecision;
  method: PosMappingMethod;
  scopeBasis: PosMappingScope;
  notes: string;
  evidence: Record<string, unknown>;
  expectedVersion: number;
};
export type PosMappingsArtifact = {
  schemaVersion: 1;
  brandKey: string;
  sourceSystem: string;
  storeId: string;
  sourceVersion: string;
  recipeSourceSystem: string;
  inspectionStatus: "pending_access" | "captured";
  capturedAt: string | null;
  sourceFiles: { filename: string; sha256: string }[];
  items: PosCatalogItem[];
  mappings: PosMapping[];
  generatedAt?: string;
  recipeDefinitionHash?: string;
  policy?: Record<string, unknown>;
};
export type InspectedPosMappings = {
  artifact: PosMappingsArtifact;
  artifactSha256: string;
  catalogSha256: string;
};
export type PosRecipeTarget = {
  recipe_id: string;
  definition_import_id: string;
  source_id: string;
  name: string;
  kind: string;
};

const roles = ["entree", "combo", "side", "drink", "other", "customization"];
const decisions = ["auto_exact", "approved", "rejected", "unresolved"];
const methods = [
  "exact_id_name_role",
  "config_direct_link",
  "manual_review",
  "candidate",
];
const scopes = ["captured_config_only", "observed_receipts"];
const sha = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const object = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
};
function fields(
  value: Record<string, unknown>,
  allowed: string[],
  label: string,
  required = allowed,
) {
  if (
    Object.keys(value).some((key) => !allowed.includes(key)) ||
    required.some((key) => !(key in value))
  )
    throw new Error(`${label} has missing or unrecognized fields`);
}
function text(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 1000 ||
    [...value].some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error(
      `${label} must be nonempty text without control characters`,
    );
  return value;
}
function nullableText(value: unknown, label: string) {
  return value === null ? null : text(value, label);
}
function date(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    throw new Error(`${label} must be an ISO date or null`);
  return value;
}
export const posItemKey = (
  item: Pick<PosCatalogItem, "posId" | "role" | "contextKey">,
) => canonicalJson([item.posId, item.role, item.contextKey]);

/** Normalization retains word boundaries and fractions: 1/2 never becomes 12. */
export function normalizedPosName(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
export function recipeNameRole(name: string): PosRole {
  const n = normalizedPosName(name);
  if (/\b(combo|meal|pack)\b/.test(n) || n === "big deal") return "combo";
  if (
    /\b(drink|fountain|shake|tractor|tea|milk|juice|water|lemonade)\b/.test(n)
  )
    return "drink";
  if (
    /\b(fries|chips|applesauce)\b/.test(n) ||
    /\bapple sauce\b/.test(n) ||
    /\b(personal|shareable|family) half and half\b/.test(n)
  )
    return "side";
  return "entree";
}

export function validatePosMappings(input: unknown): PosMappingsArtifact {
  const a = object(input, "POS artifact");
  const required = [
    "schemaVersion",
    "brandKey",
    "sourceSystem",
    "storeId",
    "sourceVersion",
    "recipeSourceSystem",
    "inspectionStatus",
    "capturedAt",
    "sourceFiles",
    "items",
    "mappings",
  ];
  fields(
    a,
    [...required, "generatedAt", "recipeDefinitionHash", "policy"],
    "POS artifact",
    required,
  );
  if (
    a.schemaVersion !== 1 ||
    !/^[a-z][a-z0-9_]*$/.test(text(a.brandKey, "Brand"))
  )
    throw new Error("Invalid POS artifact version or brand");
  for (const key of [
    "sourceSystem",
    "storeId",
    "sourceVersion",
    "recipeSourceSystem",
  ])
    text(a[key], key);
  if (!["pending_access", "captured"].includes(String(a.inspectionStatus)))
    throw new Error("Invalid inspection status");
  if (
    a.inspectionStatus === "pending_access"
      ? a.capturedAt !== null
      : typeof a.capturedAt !== "string" ||
        !/Z$|[+-]\d{2}:\d{2}$/.test(a.capturedAt) ||
        Number.isNaN(Date.parse(a.capturedAt))
  )
    throw new Error(
      "Configuration capture time must agree with inspection status",
    );
  if (
    a.generatedAt !== undefined &&
    (typeof a.generatedAt !== "string" ||
      Number.isNaN(Date.parse(a.generatedAt)))
  )
    throw new Error("Invalid generation time");
  if (
    a.recipeDefinitionHash !== undefined &&
    (typeof a.recipeDefinitionHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(a.recipeDefinitionHash))
  )
    throw new Error("Invalid recipe definition hash");
  if (a.policy !== undefined) object(a.policy, "POS policy");
  if (!Array.isArray(a.sourceFiles) || !a.sourceFiles.length)
    throw new Error("Hashed POS source files are required");
  for (const raw of a.sourceFiles) {
    const source = object(raw, "Source file");
    fields(source, ["filename", "sha256"], "Source file");
    text(source.filename, "Source filename");
    if (
      typeof source.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(source.sha256)
    )
      throw new Error("Invalid source SHA-256");
  }
  if (!Array.isArray(a.items) || !a.items.length || !Array.isArray(a.mappings))
    throw new Error("POS items and mappings are required");
  const items = new Map<string, PosCatalogItem>();
  for (const raw of a.items) {
    const r = object(raw, "POS item");
    fields(
      r,
      [
        "posId",
        "name",
        "itemType",
        "role",
        "size",
        "contextKey",
        "parentPosId",
        "groupId",
        "identityHold",
        "observedFrom",
        "observedThrough",
        "observationEvidence",
        "raw",
      ],
      "POS item",
    );
    for (const key of ["posId", "name", "itemType", "contextKey"])
      text(r[key], key);
    if (!roles.includes(String(r.role)) || typeof r.identityHold !== "boolean")
      throw new Error("Invalid POS role or identity hold");
    for (const key of ["size", "parentPosId", "groupId"])
      nullableText(r[key], key);
    const first = date(r.observedFrom, "First observed date"),
      last = date(r.observedThrough, "Last observed date");
    if ((first === null) !== (last === null) || (first && last && first > last))
      throw new Error("Invalid observation date bounds");
    object(r.raw, "Raw POS item");
    object(r.observationEvidence, "Observation evidence");
    const item = r as unknown as PosCatalogItem,
      key = posItemKey(item);
    if (items.has(key)) throw new Error(`Duplicate POS item: ${key}`);
    if (
      (item.role === "entree" || item.role === "combo") &&
      (item.parentPosId !== null || item.contextKey !== "root")
    )
      throw new Error("Entree/combo mappings require the root context");
    items.set(key, item);
  }
  const seen = new Set<string>();
  for (const raw of a.mappings) {
    const m = object(raw, "POS mapping");
    fields(
      m,
      [
        "posId",
        "role",
        "contextKey",
        "recipeSourceId",
        "decision",
        "method",
        "scopeBasis",
        "notes",
        "evidence",
        "expectedVersion",
      ],
      "POS mapping",
    );
    const mapping = m as unknown as PosMapping,
      key = posItemKey(mapping),
      item = items.get(key);
    if (!item || seen.has(key))
      throw new Error(`Missing or duplicate POS mapping item: ${key}`);
    seen.add(key);
    nullableText(m.recipeSourceId, "Target recipe ID");
    if (
      !decisions.includes(String(m.decision)) ||
      !methods.includes(String(m.method)) ||
      !scopes.includes(String(m.scopeBasis))
    )
      throw new Error("Invalid POS mapping decision, method or scope");
    if (
      typeof m.notes !== "string" ||
      m.notes.length > 4000 ||
      m.notes.includes("\0")
    )
      throw new Error("Invalid POS mapping notes");
    object(m.evidence, "Mapping evidence");
    if (
      !Number.isSafeInteger(m.expectedVersion) ||
      Number(m.expectedVersion) < 0
    )
      throw new Error("Invalid expected review version");
    if (
      ["approved", "rejected"].includes(mapping.decision) &&
      mapping.method !== "manual_review"
    )
      throw new Error("Human decisions require manual_review evidence");
    if (
      ["auto_exact", "approved"].includes(mapping.decision) &&
      (!mapping.recipeSourceId ||
        item.identityHold ||
        item.role === "customization")
    )
      throw new Error(
        "Held, customized or missing-target items cannot be applied",
      );
    if (
      mapping.scopeBasis === "captured_config_only" &&
      a.inspectionStatus !== "captured"
    )
      throw new Error(
        "Configuration-only mapping requires a real configuration capture",
      );
    if (
      mapping.method === "config_direct_link" &&
      a.inspectionStatus !== "captured"
    )
      throw new Error(
        "Configuration direct-link evidence requires a real configuration capture",
      );
    if (
      mapping.scopeBasis === "observed_receipts" &&
      (!item.observedFrom ||
        !item.observedThrough ||
        !Object.keys(item.observationEvidence).length)
    )
      throw new Error("Historical mapping requires dated receipt evidence");
    if (
      mapping.scopeBasis === "observed_receipts" &&
      ["auto_exact", "approved"].includes(mapping.decision)
    ) {
      const names = object(
        item.observationEvidence.observedNames,
        "Historical observed names",
      );
      if (
        !Object.keys(names).length ||
        Object.keys(names).some(
          (name) => normalizedPosName(name) !== normalizedPosName(item.name),
        )
      )
        throw new Error(
          "Historical identity has missing or conflicting observed names; retain an identity hold",
        );
    }
    if (
      mapping.decision === "auto_exact" &&
      !["exact_id_name_role", "config_direct_link"].includes(mapping.method)
    )
      throw new Error("Automatic mapping requires exact identity evidence");
  }
  return a as unknown as PosMappingsArtifact;
}

export function posCatalogSnapshot(a: PosMappingsArtifact) {
  return Object.fromEntries(
    Object.entries(a).filter(
      ([key]) => !["mappings", "generatedAt"].includes(key),
    ),
  );
}
export async function inspectPosMappingsFile(
  filename: string,
): Promise<InspectedPosMappings> {
  const bytes = await readFile(filename);
  const artifact = validatePosMappings(JSON.parse(bytes.toString("utf8")));
  return {
    artifact,
    artifactSha256: sha(bytes),
    catalogSha256: sha(canonicalJson(posCatalogSnapshot(artifact))),
  };
}

export function validateAutomaticPosTarget(
  item: PosCatalogItem,
  mapping: PosMapping,
  target: PosRecipeTarget,
) {
  if (mapping.decision !== "auto_exact") return;
  if (
    target.kind !== "menu" ||
    item.role === "other" ||
    item.role === "customization" ||
    recipeNameRole(target.name) !== item.role
  )
    throw new Error(`Automatic role/type conflict for POS ${item.posId}`);
  if (mapping.method === "config_direct_link") {
    const raw = item.raw;
    const allowedTypes = ["entree", "combo"].includes(item.role)
      ? ["MENUITEM", "COMBOITEM"]
      : ["MENUITEM", "RECIPEMOD"];
    if (
      String(raw.choicePosId ?? "") !== item.posId ||
      normalizedPosName(String(raw.choiceName ?? "")) !==
        normalizedPosName(item.name) ||
      String(raw.canonicalMenuId ?? "") !== target.source_id ||
      String(raw.choiceCanonicalMenuId ?? "") !== target.source_id ||
      normalizedPosName(String(raw.canonicalMenuName ?? "")) !==
        normalizedPosName(target.name) ||
      !allowedTypes.includes(String(raw.canonicalMenuType ?? "")) ||
      !String(raw.canonicalMenuPk ?? "") ||
      String(raw.canonicalMenuPk) !== String(raw.choiceCanonicalMenuPk ?? "") ||
      !mapping.evidence.sourceRef
    )
      throw new Error(
        "Configuration direct links require matching choice IDs/names, canonical menu IDs/names/types/keys and a source reference",
      );
  } else if (
    item.posId !== target.source_id ||
    normalizedPosName(item.name) !== normalizedPosName(target.name)
  )
    throw new Error(`Automatic ID/name conflict for POS ${item.posId}`);
  if (
    item.size &&
    !normalizedPosName(target.name)
      .split(" ")
      .join("")
      .includes(normalizedPosName(item.size).split(" ").join(""))
  )
    throw new Error(
      `Automatic size match is not supported for POS ${item.posId}`,
    );
}

type ExistingMapping = {
  item_id: string;
  recipe_id: string | null;
  definition_import_id: string | null;
  decision: PosMappingDecision;
  method: PosMappingMethod;
  scope_basis: PosMappingScope;
  evidence: Record<string, unknown>;
  notes: string;
  reviewed_by: number | null;
  version: number;
};

/** One staging transaction for the complete validated artifact and its audit rows. */
export async function importPosMappings(
  pool: Pick<Pool, "connect">,
  inspected: InspectedPosMappings,
  options: {
    apply: boolean;
    reviewerUserId?: number;
    environment?: NodeJS.ProcessEnv;
  },
) {
  const artifact = validatePosMappings(inspected.artifact),
    snapshot = posCatalogSnapshot(artifact);
  if (
    !/^[0-9a-f]{64}$/.test(inspected.artifactSha256) ||
    inspected.catalogSha256 !== sha(canonicalJson(snapshot))
  )
    throw new Error("POS artifact integrity mismatch");
  if (options.apply)
    assertCatalogImportEnvironment(options.environment ?? process.env);
  if (
    artifact.mappings.some((m) => m.method === "manual_review") &&
    (!Number.isSafeInteger(options.reviewerUserId) ||
      Number(options.reviewerUserId) <= 0)
  )
    throw new Error(
      "Human POS decisions require an authorized reviewer user ID",
    );
  const importId = catalogId(
    artifact.brandKey,
    "pos_catalog",
    artifact.sourceSystem,
    artifact.storeId,
    artifact.sourceVersion,
  );
  const client = await pool.connect();
  try {
    await client.query(options.apply ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
    if (options.apply)
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `recipe_catalog:pos:${artifact.brandKey}:${artifact.sourceSystem}:${artifact.storeId}`,
      ]);
    if (options.reviewerUserId !== undefined) {
      const actor = await client.query(
        "SELECT id FROM public.users WHERE id=$1 AND is_active=true AND lower(role)='admin'",
        [options.reviewerUserId],
      );
      if (actor.rows.length !== 1)
        throw new Error("An active admin reviewer is required");
    }
    const imports = await client.query<{
      id: string;
      content_sha256: string;
      status: string;
    }>(
      "SELECT id,content_sha256,status FROM recipe_catalog.pos_catalog_imports WHERE brand_key=$1 AND source_system=$2 AND store_id=$3 AND source_version=$4",
      [
        artifact.brandKey,
        artifact.sourceSystem,
        artifact.storeId,
        artifact.sourceVersion,
      ],
    );
    const oldImport = imports.rows[0];
    if (
      oldImport &&
      (oldImport.content_sha256 !== inspected.catalogSha256 ||
        oldImport.status !== "active")
    )
      throw new Error(
        "Changed or superseded POS source version cannot be reused",
      );
    const targetRows = await client.query<PosRecipeTarget>(
      `SELECT r.id AS recipe_id,r.source_import_id AS definition_import_id,m.external_id AS source_id,r.name,r.kind
       FROM recipe_catalog.recipes r JOIN recipe_catalog.imports i ON i.brand_key=r.brand_key AND i.id=r.source_import_id AND i.status='active'
       JOIN recipe_catalog.source_mappings m ON m.brand_key=r.brand_key AND m.recipe_id=r.id AND m.entity_kind='recipe' AND m.source_system=$2
       WHERE r.brand_key=$1`,
      [artifact.brandKey, artifact.recipeSourceSystem],
    );
    const targets = new Map(targetRows.rows.map((row) => [row.source_id, row]));
    const previous = await client.query<ExistingMapping>(
      `SELECT m.* FROM recipe_catalog.pos_recipe_mappings m
       JOIN recipe_catalog.pos_catalog_items item ON item.brand_key=m.brand_key AND item.id=m.item_id
       WHERE m.brand_key=$1 AND item.import_id=$2${options.apply ? " FOR UPDATE OF m" : ""}`,
      [artifact.brandKey, importId],
    );
    const previousById = new Map(
      previous.rows.map((row) => [row.item_id, row]),
    );
    const items = new Map(
      artifact.items.map((item) => [posItemKey(item), item]),
    );
    const changes: {
      mapping: PosMapping;
      itemId: string;
      target: PosRecipeTarget | undefined;
      version: number;
    }[] = [];
    let unchanged = 0,
      preservedHumanReviews = 0;
    for (const mapping of artifact.mappings) {
      const item = items.get(posItemKey(mapping))!;
      const itemId = catalogId(
        artifact.brandKey,
        "pos_item",
        importId,
        posItemKey(item),
      );
      const old = previousById.get(itemId),
        target = mapping.recipeSourceId
          ? targets.get(mapping.recipeSourceId)
          : undefined;
      if (mapping.recipeSourceId && !target)
        throw new Error(
          `No active ${artifact.brandKey} recipe ${mapping.recipeSourceId}`,
        );
      if (mapping.decision === "approved" && target?.kind !== "menu")
        throw new Error(
          "Sold items require menu recipe targets; prep portions need a separate conversion",
        );
      if (
        mapping.decision === "approved" &&
        target &&
        recipeNameRole(target.name) !== item.role
      )
        throw new Error(
          "Reviewed recipe role does not match the POS item's role",
        );
      if (
        mapping.decision === "approved" &&
        target &&
        item.size &&
        !normalizedPosName(target.name)
          .split(" ")
          .join("")
          .includes(normalizedPosName(item.size).split(" ").join(""))
      )
        throw new Error(
          "Reviewed recipe size does not match the POS item size",
        );
      if (
        mapping.decision === "approved" &&
        target &&
        mapping.evidence.manualReviewCsv
      ) {
        const reviewed = object(
          mapping.evidence.manualReviewCsv,
          "CSV review evidence",
        );
        if (
          reviewed.selectedRecipeSourceId !== target?.source_id ||
          normalizedPosName(
            text(reviewed.selectedRecipeName, "Reviewed recipe name"),
          ) !== normalizedPosName(target.name)
        )
          throw new Error(
            "Reviewed recipe ID/name does not match the active target",
          );
      }
      if (target) validateAutomaticPosTarget(item, mapping, target);
      if (
        old?.reviewed_by &&
        mapping.method !== "manual_review" &&
        ["auto_exact", "unresolved"].includes(mapping.decision)
      ) {
        preservedHumanReviews++;
        continue;
      }
      if (
        old?.definition_import_id &&
        target &&
        old.definition_import_id !== target.definition_import_id
      )
        throw new Error(
          "Target recipe definition changed; inspect a new POS source version before applying mappings",
        );
      const equal =
        old &&
        old.recipe_id === (target?.recipe_id ?? null) &&
        old.definition_import_id === (target?.definition_import_id ?? null) &&
        old.decision === mapping.decision &&
        old.method === mapping.method &&
        old.scope_basis === mapping.scopeBasis &&
        old.notes === mapping.notes &&
        canonicalJson(old.evidence) === canonicalJson(mapping.evidence);
      if (equal) {
        unchanged++;
        continue;
      }
      if ((old?.version ?? 0) !== mapping.expectedVersion)
        throw new Error(`Stale POS mapping review: ${posItemKey(mapping)}`);
      changes.push({
        mapping,
        itemId,
        target,
        version: (old?.version ?? 0) + 1,
      });
    }
    if (options.apply) {
      if (!oldImport) {
        await client.query(
          "UPDATE recipe_catalog.pos_catalog_imports SET status='superseded' WHERE brand_key=$1 AND source_system=$2 AND store_id=$3 AND status='active'",
          [artifact.brandKey, artifact.sourceSystem, artifact.storeId],
        );
        await client.query(
          `INSERT INTO recipe_catalog.pos_catalog_imports
          (id,brand_key,source_system,store_id,source_version,recipe_source_system,inspection_status,captured_at,content_sha256,source_files,source_snapshot,status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,'active')`,
          [
            importId,
            artifact.brandKey,
            artifact.sourceSystem,
            artifact.storeId,
            artifact.sourceVersion,
            artifact.recipeSourceSystem,
            artifact.inspectionStatus,
            artifact.capturedAt,
            inspected.catalogSha256,
            JSON.stringify(artifact.sourceFiles),
            JSON.stringify(snapshot),
          ],
        );
        const rows = artifact.items.map((item) => ({
          id: catalogId(
            artifact.brandKey,
            "pos_item",
            importId,
            posItemKey(item),
          ),
          pos_id: item.posId,
          name: item.name,
          item_type: item.itemType,
          role: item.role,
          size: item.size,
          context_key: item.contextKey,
          parent_pos_id: item.parentPosId,
          group_id: item.groupId,
          identity_hold: item.identityHold,
          observed_from: item.observedFrom,
          observed_through: item.observedThrough,
          observation_evidence: item.observationEvidence,
          raw_data: item.raw,
        }));
        await client.query(
          `INSERT INTO recipe_catalog.pos_catalog_items
          (id,brand_key,import_id,pos_id,name,item_type,role,size,context_key,parent_pos_id,group_id,identity_hold,observed_from,observed_through,observation_evidence,raw_data)
          SELECT id,$1,$2,pos_id,name,item_type,role,size,context_key,parent_pos_id,group_id,identity_hold,observed_from,observed_through,observation_evidence,raw_data
          FROM jsonb_to_recordset($3::jsonb) AS x(id uuid,pos_id text,name text,item_type text,role text,size text,context_key text,parent_pos_id text,group_id text,identity_hold boolean,observed_from date,observed_through date,observation_evidence jsonb,raw_data jsonb)`,
          [artifact.brandKey, importId, JSON.stringify(rows)],
        );
      }
      if (changes.length) {
        const rows = changes.map(({ mapping: m, itemId, target, version }) => ({
          item_id: itemId,
          recipe_id: target?.recipe_id ?? null,
          definition_import_id: target?.definition_import_id ?? null,
          decision: m.decision,
          method: m.method,
          scope_basis: m.scopeBasis,
          evidence: m.evidence,
          review_source_sha256: inspected.artifactSha256,
          notes: m.notes,
          reviewed_by:
            m.method === "manual_review" ? options.reviewerUserId : null,
          version,
        }));
        await client.query(
          `WITH saved AS (
          INSERT INTO recipe_catalog.pos_recipe_mappings (brand_key,item_id,recipe_id,definition_import_id,decision,method,scope_basis,review_source_sha256,evidence,notes,reviewed_by,reviewed_at,version)
          SELECT $1,item_id,recipe_id,definition_import_id,decision,method,scope_basis,review_source_sha256,evidence,notes,reviewed_by,clock_timestamp(),version
          FROM jsonb_to_recordset($2::jsonb) AS x(item_id uuid,recipe_id uuid,definition_import_id uuid,decision text,method text,scope_basis text,review_source_sha256 text,evidence jsonb,notes text,reviewed_by integer,version integer)
          ON CONFLICT (brand_key,item_id) DO UPDATE SET recipe_id=EXCLUDED.recipe_id,definition_import_id=EXCLUDED.definition_import_id,
            decision=EXCLUDED.decision,method=EXCLUDED.method,scope_basis=EXCLUDED.scope_basis,review_source_sha256=EXCLUDED.review_source_sha256,evidence=EXCLUDED.evidence,notes=EXCLUDED.notes,
            reviewed_by=EXCLUDED.reviewed_by,reviewed_at=EXCLUDED.reviewed_at,version=EXCLUDED.version
          RETURNING *)
          INSERT INTO recipe_catalog.pos_recipe_mapping_history (brand_key,item_id,recipe_id,definition_import_id,decision,method,scope_basis,review_source_sha256,evidence,notes,reviewed_by,reviewed_at,version)
          SELECT brand_key,item_id,recipe_id,definition_import_id,decision,method,scope_basis,review_source_sha256,evidence,notes,reviewed_by,reviewed_at,version FROM saved`,
          [artifact.brandKey, JSON.stringify(rows)],
        );
      }
    }
    await client.query("COMMIT");
    return {
      mode: options.apply ? "applied" : "dry_run",
      importId,
      sourceVersion: artifact.sourceVersion,
      inspectionStatus: artifact.inspectionStatus,
      items: artifact.items.length,
      mappings: artifact.mappings.length,
      changed: changes.length,
      unchanged,
      preservedHumanReviews,
      artifactSha256: inspected.artifactSha256,
      versions: changes.map((row) => ({
        key: posItemKey(row.mapping),
        version: row.version,
      })),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
