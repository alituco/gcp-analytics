import type { Pool } from "pg";
import {
  normalizedPosName,
  type PosMappingDecision,
  type PosMappingMethod,
  type PosMappingScope,
  type PosRole,
} from "../services/recipeCatalog/pos/importPosMappings";

export type StoredPosRecipeMapping = {
  brandKey: string;
  sourceSystem: string;
  storeId: string;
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
  importId: string;
  sourceVersion: string;
  inspectionStatus: "pending_access" | "captured";
  capturedAt: string | Date | null;
  recipeId: string | null;
  recipeSourceId: string | null;
  recipeName: string | null;
  definitionImportId: string | null;
  definitionCurrent: boolean;
  decision: PosMappingDecision | null;
  method: PosMappingMethod | null;
  scopeBasis: PosMappingScope | null;
  evidence: Record<string, unknown> | null;
  notes: string | null;
  version: number | null;
  reviewedBy: number | null;
  reviewedAt: string | Date | null;
  reviewSourceSha256: string | null;
};

/** Return only the active store/source snapshot; keep unresolved and stale
 * rows visible for review. Call the receipt guard before applying a row. */
export async function listCatalogPosRecipeMappings(
  pool: Pick<Pool, "query">,
  scope: {
    brandKey: string;
    sourceSystem: string;
    storeId: string;
    sourceVersion?: string;
  },
): Promise<StoredPosRecipeMapping[]> {
  const result = await pool.query<StoredPosRecipeMapping>(
    `SELECT imported.brand_key AS "brandKey",imported.source_system AS "sourceSystem",imported.store_id AS "storeId",
      item.pos_id AS "posId",item.name,item.item_type AS "itemType",item.role,item.size,
      item.context_key AS "contextKey",item.parent_pos_id AS "parentPosId",item.group_id AS "groupId",
      item.identity_hold AS "identityHold",to_char(item.observed_from,'YYYY-MM-DD') AS "observedFrom",
      to_char(item.observed_through,'YYYY-MM-DD') AS "observedThrough",item.observation_evidence AS "observationEvidence",
      imported.id AS "importId",imported.source_version AS "sourceVersion",imported.inspection_status AS "inspectionStatus",
      imported.captured_at AS "capturedAt",mapping.recipe_id AS "recipeId",source.external_id AS "recipeSourceId",
      recipe.name AS "recipeName",mapping.definition_import_id AS "definitionImportId",
      COALESCE(definition.status='active' AND recipe.source_import_id=mapping.definition_import_id,false) AS "definitionCurrent",
      mapping.decision,mapping.method,mapping.scope_basis AS "scopeBasis",mapping.evidence,mapping.notes,mapping.version,
      mapping.reviewed_by AS "reviewedBy",mapping.reviewed_at AS "reviewedAt",mapping.review_source_sha256 AS "reviewSourceSha256"
     FROM recipe_catalog.pos_catalog_imports imported
     JOIN recipe_catalog.pos_catalog_items item ON item.brand_key=imported.brand_key AND item.import_id=imported.id
     LEFT JOIN recipe_catalog.pos_recipe_mappings mapping ON mapping.brand_key=item.brand_key AND mapping.item_id=item.id
     LEFT JOIN recipe_catalog.recipes recipe ON recipe.brand_key=mapping.brand_key AND recipe.id=mapping.recipe_id
     LEFT JOIN recipe_catalog.imports definition ON definition.brand_key=mapping.brand_key AND definition.id=mapping.definition_import_id
     LEFT JOIN recipe_catalog.source_mappings source ON source.brand_key=recipe.brand_key AND source.recipe_id=recipe.id
       AND source.entity_kind='recipe' AND source.source_system=imported.recipe_source_system
     WHERE imported.brand_key=$1 AND imported.source_system=$2 AND imported.store_id=$3 AND imported.status='active'
       ${scope.sourceVersion === undefined ? "" : "AND imported.source_version=$4"}
     ORDER BY item.pos_id,item.role,item.context_key`,
    scope.sourceVersion === undefined
      ? [scope.brandKey, scope.sourceSystem, scope.storeId]
      : [
          scope.brandKey,
          scope.sourceSystem,
          scope.storeId,
          scope.sourceVersion,
        ],
  );
  return result.rows;
}

/** Evidence scope is checked for every receipt, not inferred from a current
 * configuration date. This also prevents using a review for another role or
 * parent context and keeps reused IDs and toppings out of the base analysis. */
export function posMappingAppliesToReceipt(
  mapping: StoredPosRecipeMapping,
  receipt: {
    brandKey: string;
    sourceSystem: string;
    storeId: string;
    posId: string;
    name: string;
    role: PosRole;
    contextKey: string;
    businessDate: string;
    occurredAt?: string;
    size?: string | null;
  },
) {
  const receiptDay = new Date(`${receipt.businessDate}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(receipt.businessDate) ||
    Number.isNaN(receiptDay.getTime()) ||
    receiptDay.toISOString().slice(0, 10) !== receipt.businessDate ||
    mapping.brandKey !== receipt.brandKey ||
    mapping.sourceSystem !== receipt.sourceSystem ||
    mapping.storeId !== receipt.storeId ||
    !["auto_exact", "approved"].includes(mapping.decision ?? "") ||
    !mapping.definitionCurrent ||
    !mapping.recipeId ||
    mapping.identityHold ||
    mapping.role === "customization" ||
    mapping.posId !== receipt.posId ||
    mapping.role !== receipt.role ||
    mapping.contextKey !== receipt.contextKey ||
    normalizedPosName(mapping.name) !== normalizedPosName(receipt.name)
  )
    return false;
  if (
    mapping.size &&
    receipt.size &&
    normalizedPosName(mapping.size) !== normalizedPosName(receipt.size)
  )
    return false;
  if (mapping.scopeBasis === "observed_receipts")
    return Boolean(
      mapping.observedFrom &&
      mapping.observedThrough &&
      Object.keys(mapping.observationEvidence).length &&
      receipt.businessDate >= mapping.observedFrom &&
      receipt.businessDate <= mapping.observedThrough,
    );
  if (
    mapping.scopeBasis === "captured_config_only" &&
    mapping.inspectionStatus === "captured" &&
    mapping.capturedAt
  ) {
    const captured = new Date(mapping.capturedAt);
    if (Number.isNaN(captured.getTime())) return false;
    if (receipt.occurredAt) {
      const occurred = new Date(receipt.occurredAt);
      return (
        /Z$|[+-]\d{2}:\d{2}$/.test(receipt.occurredAt) &&
        !Number.isNaN(occurred.getTime()) &&
        occurred >= captured
      );
    }
    // A date alone cannot establish whether a same-day sale preceded capture.
    return receipt.businessDate > captured.toISOString().slice(0, 10);
  }
  return false;
}
