import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

import { pool } from "../config/db";

type Queryable = Pick<PoolClient, "query">;

export type DunnLtoRevisionStatus = "draft" | "published" | "superseded";
export type DunnLtoItemInclusionStatus = "included" | "pending";
export type DunnLtoAliasStatus = "pending" | "approved" | "rejected";
export type DunnLtoExportRunStatus = "running" | "succeeded" | "failed";

export type DunnLtoCampaignAliasInput = {
  sourceItemId: string;
  buttonName: string;
  status: DunnLtoAliasStatus;
  reviewNote?: string | null;
};

export type DunnLtoCampaignItemInput = {
  itemId: string;
  externalId?: string | null;
  workbookItemName: string;
  variation?: string | null;
  outputItemName: string;
  inclusionStatus: DunnLtoItemInclusionStatus;
  displayOrder: number;
  aliases: DunnLtoCampaignAliasInput[];
};

export type DunnLtoCampaignAlias = {
  id: number;
  targetItemId: string;
  sourceItemId: string;
  buttonName: string;
  status: DunnLtoAliasStatus;
  reviewNote: string | null;
  reviewedByUserId: number | null;
  reviewedAt: string | null;
  createdAt: string;
};

export type DunnLtoCampaignItem = {
  itemId: string;
  externalId: string | null;
  workbookItemName: string;
  variation: string | null;
  outputItemName: string;
  inclusionStatus: DunnLtoItemInclusionStatus;
  displayOrder: number;
  createdAt: string;
  aliases: DunnLtoCampaignAlias[];
};

export type DunnLtoApprovedMapping = {
  itemId: string;
  outputItemName: string;
  sourceItemId: string;
  buttonName: string;
};

export type DunnLtoCampaignSummary = {
  campaignId: number;
  brandKey: string;
  campaignKey: string;
  campaignRowVersion: number;
  archivedAt: string | null;
  archivedByUserId: number | null;
  revisionId: number;
  revisionNo: number;
  revisionStatus: DunnLtoRevisionStatus;
  revisionRowVersion: number;
  label: string;
  description: string | null;
  minDate: string;
  effectiveEndDate: string | null;
  filenamePrefix: string;
  contentHash: string;
  createdByUserId: number | null;
  updatedByUserId: number | null;
  publishedByUserId: number | null;
  expectedItemCount: number;
  includedItemCount: number;
  pendingItemCount: number;
  approvedAliasCount: number;
  pendingAliasCount: number;
  rejectedAliasCount: number;
  draftRevisionId: number | null;
  draftRevisionNo: number | null;
  publishedRevisionId: number | null;
  publishedRevisionNo: number | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
};

export type DunnLtoCampaignDetail = DunnLtoCampaignSummary & {
  items: DunnLtoCampaignItem[];
  approvedMappings: DunnLtoApprovedMapping[];
};

export type DunnLtoExportRun = {
  id: number;
  campaignId: number;
  revisionId: number;
  revisionContentHash: string;
  requestedByUserId: number | null;
  requestedByEmail: string | null;
  startDate: string;
  endDate: string;
  status: DunnLtoExportRunStatus;
  rowCount: number | null;
  errorText: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  startedAt: string;
  finishedAt: string | null;
};

export type DunnLtoCampaignRepositoryErrorCode =
  | "conflict"
  | "invalid_state"
  | "not_found"
  | "validation";

export class DunnLtoCampaignRepositoryError extends Error {
  constructor(
    public readonly code: DunnLtoCampaignRepositoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DunnLtoCampaignRepositoryError";
  }
}

type SummaryRow = {
  campaign_id: number | string;
  brand_key: string;
  campaign_key: string;
  campaign_row_version: number | string;
  archived_at: Date | string | null;
  archived_by_user_id: number | string | null;
  revision_id: number | string;
  revision_no: number | string;
  revision_status: DunnLtoRevisionStatus;
  revision_row_version: number | string;
  label: string;
  description: string | null;
  min_date: Date | string;
  effective_end_date: Date | string | null;
  filename_prefix: string;
  content_hash: string;
  created_by_user_id: number | string | null;
  updated_by_user_id: number | string | null;
  published_by_user_id: number | string | null;
  expected_item_count: number | string;
  included_item_count: number | string;
  pending_item_count: number | string;
  approved_alias_count: number | string;
  pending_alias_count: number | string;
  rejected_alias_count: number | string;
  draft_revision_id: number | string | null;
  draft_revision_no: number | string | null;
  published_revision_id: number | string | null;
  published_revision_no: number | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  published_at: Date | string | null;
};

type ItemRow = {
  item_id: string;
  external_id: string | null;
  workbook_item_name: string;
  variation: string | null;
  output_item_name: string;
  inclusion_status: DunnLtoItemInclusionStatus;
  display_order: number | string;
  created_at: Date | string;
};

type AliasRow = {
  id: number | string;
  target_item_id: string;
  source_item_id: string;
  button_name: string;
  status: DunnLtoAliasStatus;
  review_note: string | null;
  reviewed_by_user_id: number | string | null;
  reviewed_at: Date | string | null;
  created_at: Date | string;
};

type ExportRunRow = {
  id: number | string;
  campaign_id: number | string;
  revision_id: number | string;
  revision_content_hash: string;
  requested_by_user_id: number | string | null;
  requested_by_email: string | null;
  start_date: Date | string;
  end_date: Date | string;
  status: DunnLtoExportRunStatus;
  row_count: number | string | null;
  error_text: string | null;
  metadata: unknown;
  created_at: Date | string;
  started_at: Date | string;
  finished_at: Date | string | null;
};

const SUMMARY_COLUMNS = `
  campaign.id AS campaign_id,
  campaign.brand_key,
  campaign.campaign_key,
  campaign.row_version AS campaign_row_version,
  campaign.archived_at,
  campaign.archived_by_user_id,
  revision.id AS revision_id,
  revision.revision_no,
  revision.status AS revision_status,
  revision.row_version AS revision_row_version,
  revision.label,
  revision.description,
  revision.effective_start_date::text AS min_date,
  revision.effective_end_date::text,
  revision.filename_prefix,
  revision.content_hash,
  revision.created_by_user_id,
  revision.updated_by_user_id,
  revision.published_by_user_id,
  counts.expected_item_count,
  counts.included_item_count,
  counts.pending_item_count,
  counts.approved_alias_count,
  counts.pending_alias_count,
  counts.rejected_alias_count,
  draft.id AS draft_revision_id,
  draft.revision_no AS draft_revision_no,
  published.id AS published_revision_id,
  published.revision_no AS published_revision_no,
  revision.created_at,
  revision.updated_at,
  revision.published_at
`;

const SUMMARY_JOINS = `
  LEFT JOIN LATERAL (
    SELECT id, revision_no
    FROM public.dunn_lto_campaign_revisions
    WHERE campaign_id = campaign.id AND status = 'draft'
    LIMIT 1
  ) draft ON true
  LEFT JOIN LATERAL (
    SELECT id, revision_no
    FROM public.dunn_lto_campaign_revisions
    WHERE campaign_id = campaign.id AND status = 'published'
    LIMIT 1
  ) published ON true
  LEFT JOIN LATERAL (
    SELECT
      COUNT(DISTINCT item.item_id)::int AS expected_item_count,
      COUNT(DISTINCT item.item_id)
        FILTER (WHERE item.inclusion_status = 'included')::int
        AS included_item_count,
      COUNT(DISTINCT item.item_id)
        FILTER (WHERE item.inclusion_status = 'pending')::int
        AS pending_item_count,
      COUNT(alias.id) FILTER (WHERE alias.status = 'approved')::int
        AS approved_alias_count,
      COUNT(alias.id) FILTER (WHERE alias.status = 'pending')::int
        AS pending_alias_count,
      COUNT(alias.id) FILTER (WHERE alias.status = 'rejected')::int
        AS rejected_alias_count
    FROM public.dunn_lto_campaign_items item
    LEFT JOIN public.dunn_lto_campaign_aliases alias
      ON alias.revision_id = item.revision_id
     AND alias.target_item_id = item.item_id
    WHERE item.revision_id = revision.id
  ) counts ON true
`;

function integer(value: number | string | null): number | null {
  if (value === null) return null;
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new Error(
      `database integer is outside the safe range: ${String(value)}`,
    );
  }
  return result;
}

function requiredInteger(value: number | string): number {
  return integer(value) as number;
}

function timestamp(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function dateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function summaryFromRow(row: SummaryRow): DunnLtoCampaignSummary {
  return {
    campaignId: requiredInteger(row.campaign_id),
    brandKey: row.brand_key,
    campaignKey: row.campaign_key,
    campaignRowVersion: requiredInteger(row.campaign_row_version),
    archivedAt: timestamp(row.archived_at),
    archivedByUserId: integer(row.archived_by_user_id),
    revisionId: requiredInteger(row.revision_id),
    revisionNo: requiredInteger(row.revision_no),
    revisionStatus: row.revision_status,
    revisionRowVersion: requiredInteger(row.revision_row_version),
    label: row.label,
    description: row.description,
    minDate: dateOnly(row.min_date) as string,
    effectiveEndDate: dateOnly(row.effective_end_date),
    filenamePrefix: row.filename_prefix,
    contentHash: row.content_hash,
    createdByUserId: integer(row.created_by_user_id),
    updatedByUserId: integer(row.updated_by_user_id),
    publishedByUserId: integer(row.published_by_user_id),
    expectedItemCount: requiredInteger(row.expected_item_count),
    includedItemCount: requiredInteger(row.included_item_count),
    pendingItemCount: requiredInteger(row.pending_item_count),
    approvedAliasCount: requiredInteger(row.approved_alias_count),
    pendingAliasCount: requiredInteger(row.pending_alias_count),
    rejectedAliasCount: requiredInteger(row.rejected_alias_count),
    draftRevisionId: integer(row.draft_revision_id),
    draftRevisionNo: integer(row.draft_revision_no),
    publishedRevisionId: integer(row.published_revision_id),
    publishedRevisionNo: integer(row.published_revision_no),
    createdAt: timestamp(row.created_at) as string,
    updatedAt: timestamp(row.updated_at) as string,
    publishedAt: timestamp(row.published_at),
  };
}

function exactText(value: unknown, field: string, maxLength = 500): string {
  const text = String(value ?? "");
  if (!text || text.trim() !== text) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} is required and cannot have leading or trailing whitespace`,
    );
  }
  if (text.length > maxLength) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must be ${maxLength} characters or fewer`,
    );
  }
  rejectControlCharacters(text, field);
  return text;
}

function exactNonblankText(
  value: unknown,
  field: string,
  maxLength = 500,
): string {
  const text = String(value ?? "");
  if (!text.trim()) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} is required`,
    );
  }
  if (text.length > maxLength) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must be ${maxLength} characters or fewer`,
    );
  }
  rejectControlCharacters(text, field);
  return text;
}

function rejectControlCharacters(value: string, field: string): void {
  if (
    Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || codePoint === 0x7f;
    })
  ) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} cannot contain control characters`,
    );
  }
}

function normalizedText(
  value: unknown,
  field: string,
  maxLength = 500,
): string {
  const text = String(value ?? "").trim();
  if (!text) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} is required`,
    );
  }
  if (text.length > maxLength) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must be ${maxLength} characters or fewer`,
    );
  }
  rejectControlCharacters(text, field);
  return text;
}

function optionalText(value: unknown, maxLength = 2000): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > maxLength) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `text must be ${maxLength} characters or fewer`,
    );
  }
  rejectControlCharacters(text, "text");
  return text;
}

function numericItemId(value: unknown, field: string): string {
  const text = exactText(value, field, 32);
  if (!/^[0-9]{1,32}$/.test(text)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must contain 1 to 32 digits`,
    );
  }
  return text;
}

function csvSafeOutputName(value: unknown, field: string): string {
  const text = normalizedText(value, field);
  if (/^[=+\-@]/.test(text)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} cannot begin with a spreadsheet formula prefix`,
    );
  }
  return text;
}

function positiveInteger(value: unknown, field: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must be a positive integer`,
    );
  }
  return number;
}

function ymd(value: unknown, field: string): string {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must use YYYY-MM-DD`,
    );
  }
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== text
  ) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      `${field} must be a valid calendar date`,
    );
  }
  return text;
}

function filenamePrefix(value: unknown): string {
  const text = normalizedText(value, "filenamePrefix", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(text)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "filenamePrefix may contain only letters, numbers, dots, underscores, and hyphens",
    );
  }
  return text;
}

function campaignKey(value: unknown): string {
  const text = exactText(value, "campaignKey", 100);
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(text)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "campaignKey must contain lowercase words separated by underscores",
    );
  }
  return text;
}

function actorId(value: unknown, field: string): number {
  return positiveInteger(value, field);
}

type NormalizedDraft = {
  label: string;
  description: string | null;
  minDate: string;
  effectiveEndDate: string | null;
  filenamePrefix: string;
  items: DunnLtoCampaignItemInput[];
};

function normalizeItems(
  rawItems: DunnLtoCampaignItemInput[],
): DunnLtoCampaignItemInput[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "a campaign draft must contain at least one expected workbook item",
    );
  }
  if (rawItems.length > 250) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "a campaign draft cannot contain more than 250 expected items",
    );
  }

  const itemIds = new Set<string>();
  const displayOrders = new Set<number>();
  const exactAliasPairs = new Set<string>();
  let totalAliasCount = 0;
  const items = rawItems.map((raw, itemIndex) => {
    const itemId = numericItemId(raw.itemId, `items[${itemIndex}].itemId`);
    const displayOrder = positiveInteger(
      raw.displayOrder,
      `items[${itemIndex}].displayOrder`,
    );
    if (itemIds.has(itemId)) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `duplicate expected itemId: ${itemId}`,
      );
    }
    if (displayOrders.has(displayOrder)) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `duplicate item displayOrder: ${displayOrder}`,
      );
    }
    itemIds.add(itemId);
    displayOrders.add(displayOrder);

    if (
      raw.inclusionStatus !== "included" &&
      raw.inclusionStatus !== "pending"
    ) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `items[${itemIndex}].inclusionStatus must be included or pending`,
      );
    }
    if (!Array.isArray(raw.aliases)) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `items[${itemIndex}].aliases must be an array`,
      );
    }
    if (raw.aliases.length > 20) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `items[${itemIndex}] cannot contain more than 20 aliases`,
      );
    }
    totalAliasCount += raw.aliases.length;
    if (totalAliasCount > 500) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        "a campaign draft cannot contain more than 500 aliases",
      );
    }

    const aliases = raw.aliases.map((rawAlias, aliasIndex) => {
      const sourceItemId = numericItemId(
        rawAlias.sourceItemId,
        `items[${itemIndex}].aliases[${aliasIndex}].sourceItemId`,
      );
      const buttonName = exactNonblankText(
        rawAlias.buttonName,
        `items[${itemIndex}].aliases[${aliasIndex}].buttonName`,
      );
      if (
        rawAlias.status !== "pending" &&
        rawAlias.status !== "approved" &&
        rawAlias.status !== "rejected"
      ) {
        throw new DunnLtoCampaignRepositoryError(
          "validation",
          `items[${itemIndex}].aliases[${aliasIndex}].status is invalid`,
        );
      }
      const pairKey = `${sourceItemId}\0${buttonName}`;
      if (exactAliasPairs.has(pairKey)) {
        throw new DunnLtoCampaignRepositoryError(
          "validation",
          `duplicate exact alias pair: ${sourceItemId} + ${buttonName}`,
        );
      }
      exactAliasPairs.add(pairKey);
      return {
        sourceItemId,
        buttonName,
        status: rawAlias.status,
        reviewNote: optionalText(rawAlias.reviewNote, 2000),
      };
    });

    const approvedCount = aliases.filter(
      (alias) => alias.status === "approved",
    ).length;
    if (raw.inclusionStatus === "included" && approvedCount === 0) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `included item ${itemId} must have at least one approved alias`,
      );
    }
    if (raw.inclusionStatus === "pending" && approvedCount > 0) {
      throw new DunnLtoCampaignRepositoryError(
        "validation",
        `pending item ${itemId} cannot have an approved alias`,
      );
    }

    return {
      itemId,
      externalId:
        raw.externalId === null || raw.externalId === undefined
          ? null
          : exactText(raw.externalId, `items[${itemIndex}].externalId`, 100),
      workbookItemName: normalizedText(
        raw.workbookItemName,
        `items[${itemIndex}].workbookItemName`,
      ),
      variation: optionalText(raw.variation, 100),
      outputItemName: csvSafeOutputName(
        raw.outputItemName,
        `items[${itemIndex}].outputItemName`,
      ),
      inclusionStatus: raw.inclusionStatus,
      displayOrder,
      aliases,
    };
  });

  return items.sort(
    (left, right) =>
      left.displayOrder - right.displayOrder ||
      compareText(left.itemId, right.itemId),
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeDraft(input: {
  label: string;
  description?: string | null;
  minDate: string;
  effectiveEndDate?: string | null;
  filenamePrefix: string;
  items: DunnLtoCampaignItemInput[];
}): NormalizedDraft {
  const minDate = ymd(input.minDate, "minDate");
  const effectiveEndDate =
    input.effectiveEndDate === null || input.effectiveEndDate === undefined
      ? null
      : ymd(input.effectiveEndDate, "effectiveEndDate");
  if (effectiveEndDate !== null && effectiveEndDate < minDate) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "effectiveEndDate must be on or after minDate",
    );
  }
  return {
    label: normalizedText(input.label, "label", 200),
    description: optionalText(input.description, 2000),
    minDate,
    effectiveEndDate,
    filenamePrefix: filenamePrefix(input.filenamePrefix),
    items: normalizeItems(input.items),
  };
}

function contentHash(draft: NormalizedDraft): string {
  const canonical = {
    label: draft.label,
    description: draft.description,
    minDate: draft.minDate,
    effectiveEndDate: draft.effectiveEndDate,
    filenamePrefix: draft.filenamePrefix,
    items: draft.items.map((item) => ({
      itemId: item.itemId,
      externalId: item.externalId ?? null,
      workbookItemName: item.workbookItemName,
      variation: item.variation ?? null,
      outputItemName: item.outputItemName,
      inclusionStatus: item.inclusionStatus,
      displayOrder: item.displayOrder,
      aliases: [...item.aliases]
        .sort(
          (left, right) =>
            compareText(left.sourceItemId, right.sourceItemId) ||
            compareText(left.buttonName, right.buttonName),
        )
        .map((alias) => ({
          sourceItemId: alias.sourceItemId,
          buttonName: alias.buttonName,
          status: alias.status,
          reviewNote: alias.reviewNote ?? null,
        })),
    })),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export const dunnLtoCampaignRepositoryTestUtils = {
  contentHash,
  normalizeDraft,
};

async function withTransaction<T>(
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function insertDraftItems(
  queryable: Queryable,
  revisionId: number,
  draft: NormalizedDraft,
  actorUserId: number,
): Promise<void> {
  const itemRows = draft.items.map((item) => ({
    item_id: item.itemId,
    external_id: item.externalId ?? null,
    workbook_item_name: item.workbookItemName,
    variation: item.variation ?? null,
    output_item_name: item.outputItemName,
    inclusion_status: item.inclusionStatus,
    display_order: item.displayOrder,
  }));
  if (itemRows.length > 0) {
    await queryable.query(
      `
        INSERT INTO public.dunn_lto_campaign_items (
          revision_id,
          item_id,
          external_id,
          workbook_item_name,
          variation,
          output_item_name,
          inclusion_status,
          display_order,
          created_by_user_id
        )
        SELECT
          $1,
          input.item_id,
          input.external_id,
          input.workbook_item_name,
          input.variation,
          input.output_item_name,
          input.inclusion_status,
          input.display_order,
          $3
        FROM jsonb_to_recordset($2::jsonb) AS input(
          item_id text,
          external_id text,
          workbook_item_name text,
          variation text,
          output_item_name text,
          inclusion_status text,
          display_order integer
        )
      `,
      [revisionId, JSON.stringify(itemRows), actorUserId],
    );
  }

  const aliasRows = draft.items.flatMap((item) =>
    item.aliases.map((alias) => ({
      target_item_id: item.itemId,
      source_item_id: alias.sourceItemId,
      button_name: alias.buttonName,
      status: alias.status,
      review_note: alias.reviewNote ?? null,
    })),
  );
  if (aliasRows.length > 0) {
    await queryable.query(
      `
        INSERT INTO public.dunn_lto_campaign_aliases (
          revision_id,
          target_item_id,
          source_item_id,
          button_name,
          status,
          review_note,
          reviewed_by_user_id,
          reviewed_at,
          created_by_user_id
        )
        SELECT
          $1,
          input.target_item_id,
          input.source_item_id,
          input.button_name,
          input.status,
          input.review_note,
          CASE WHEN input.status = 'pending' THEN NULL ELSE $3 END,
          CASE WHEN input.status = 'pending' THEN NULL ELSE now() END,
          $3
        FROM jsonb_to_recordset($2::jsonb) AS input(
          target_item_id text,
          source_item_id text,
          button_name text,
          status text,
          review_note text
        )
      `,
      [revisionId, JSON.stringify(aliasRows), actorUserId],
    );
  }
}

async function loadDetailByRevisionId(
  queryable: Queryable,
  revisionId: number,
): Promise<DunnLtoCampaignDetail | null> {
  const summaryResult = await queryable.query<SummaryRow>(
    `
      SELECT ${SUMMARY_COLUMNS}
      FROM public.dunn_lto_campaign_revisions revision
      JOIN public.dunn_lto_campaigns campaign ON campaign.id = revision.campaign_id
      ${SUMMARY_JOINS}
      WHERE revision.id = $1
    `,
    [revisionId],
  );
  const summaryRow = summaryResult.rows[0];
  if (!summaryRow) return null;

  const itemResult = await queryable.query<ItemRow>(
    `
      SELECT
        item_id,
        external_id,
        workbook_item_name,
        variation,
        output_item_name,
        inclusion_status,
        display_order,
        created_at
      FROM public.dunn_lto_campaign_items
      WHERE revision_id = $1
      ORDER BY display_order, item_id
    `,
    [revisionId],
  );
  const aliasResult = await queryable.query<AliasRow>(
    `
      SELECT
        id,
        target_item_id,
        source_item_id,
        button_name,
        status,
        review_note,
        reviewed_by_user_id,
        reviewed_at,
        created_at
      FROM public.dunn_lto_campaign_aliases
      WHERE revision_id = $1
      ORDER BY target_item_id, source_item_id, button_name
    `,
    [revisionId],
  );

  const aliasesByItem = new Map<string, DunnLtoCampaignAlias[]>();
  for (const row of aliasResult.rows) {
    const alias: DunnLtoCampaignAlias = {
      id: requiredInteger(row.id),
      targetItemId: row.target_item_id,
      sourceItemId: row.source_item_id,
      buttonName: row.button_name,
      status: row.status,
      reviewNote: row.review_note,
      reviewedByUserId: integer(row.reviewed_by_user_id),
      reviewedAt: timestamp(row.reviewed_at),
      createdAt: timestamp(row.created_at) as string,
    };
    const aliases = aliasesByItem.get(alias.targetItemId) ?? [];
    aliases.push(alias);
    aliasesByItem.set(alias.targetItemId, aliases);
  }

  const items: DunnLtoCampaignItem[] = itemResult.rows.map((row) => ({
    itemId: row.item_id,
    externalId: row.external_id,
    workbookItemName: row.workbook_item_name,
    variation: row.variation,
    outputItemName: row.output_item_name,
    inclusionStatus: row.inclusion_status,
    displayOrder: requiredInteger(row.display_order),
    createdAt: timestamp(row.created_at) as string,
    aliases: aliasesByItem.get(row.item_id) ?? [],
  }));
  const approvedMappings = items.flatMap((item) =>
    item.inclusionStatus === "included"
      ? item.aliases
          .filter((alias) => alias.status === "approved")
          .map((alias) => ({
            itemId: item.itemId,
            outputItemName: item.outputItemName,
            sourceItemId: alias.sourceItemId,
            buttonName: alias.buttonName,
          }))
      : [],
  );

  return {
    ...summaryFromRow(summaryRow),
    items,
    approvedMappings,
  };
}

export async function listPublishedDunnLtoCampaigns(
  brandKey: string,
): Promise<DunnLtoCampaignSummary[]> {
  const normalizedBrand = exactText(brandKey, "brandKey", 100);
  const { rows } = await pool.query<SummaryRow>(
    `
      SELECT ${SUMMARY_COLUMNS}
      FROM public.dunn_lto_campaigns campaign
      JOIN public.dunn_lto_campaign_revisions revision
        ON revision.campaign_id = campaign.id
       AND revision.status = 'published'
      ${SUMMARY_JOINS}
      WHERE campaign.brand_key = $1
        AND campaign.archived_at IS NULL
      ORDER BY revision.effective_start_date DESC, campaign.campaign_key
    `,
    [normalizedBrand],
  );
  return rows.map(summaryFromRow);
}

export async function listDunnLtoCampaignAdminSummaries(
  brandKey: string,
): Promise<DunnLtoCampaignSummary[]> {
  const normalizedBrand = exactText(brandKey, "brandKey", 100);
  const { rows } = await pool.query<SummaryRow>(
    `
      SELECT ${SUMMARY_COLUMNS}
      FROM public.dunn_lto_campaigns campaign
      JOIN LATERAL (
        SELECT selected.*
        FROM public.dunn_lto_campaign_revisions selected
        WHERE selected.campaign_id = campaign.id
        ORDER BY
          CASE selected.status
            WHEN 'draft' THEN 0
            WHEN 'published' THEN 1
            ELSE 2
          END,
          selected.revision_no DESC
        LIMIT 1
      ) revision ON true
      ${SUMMARY_JOINS}
      WHERE campaign.brand_key = $1
      ORDER BY
        (campaign.archived_at IS NOT NULL),
        revision.effective_start_date DESC,
        campaign.campaign_key
    `,
    [normalizedBrand],
  );
  return rows.map(summaryFromRow);
}

export async function getDunnLtoCampaignDetail(input: {
  brandKey: string;
  campaignKey: string;
  revisionId?: number;
  preferDraft?: boolean;
}): Promise<DunnLtoCampaignDetail | null> {
  const brand = exactText(input.brandKey, "brandKey", 100);
  const key = campaignKey(input.campaignKey);
  const revisionId =
    input.revisionId === undefined
      ? null
      : positiveInteger(input.revisionId, "revisionId");
  const preferDraft = input.preferDraft !== false;
  const { rows } = await pool.query<{ id: number | string }>(
    `
      SELECT revision.id
      FROM public.dunn_lto_campaigns campaign
      JOIN public.dunn_lto_campaign_revisions revision
        ON revision.campaign_id = campaign.id
      WHERE campaign.brand_key = $1
        AND campaign.campaign_key = $2
        AND ($3::bigint IS NULL OR revision.id = $3)
      ORDER BY
        CASE
          WHEN $3::bigint IS NOT NULL THEN 0
          WHEN $4::boolean AND revision.status = 'draft' THEN 0
          WHEN revision.status = 'published' THEN 1
          WHEN revision.status = 'draft' THEN 2
          ELSE 3
        END,
        revision.revision_no DESC
      LIMIT 1
    `,
    [brand, key, revisionId, preferDraft],
  );
  const selectedId = rows[0]?.id;
  return selectedId === undefined
    ? null
    : loadDetailByRevisionId(pool, requiredInteger(selectedId));
}

export async function getPublishedDunnLtoCampaign(
  brandKey: string,
  rawCampaignKey: string,
): Promise<DunnLtoCampaignDetail | null> {
  const brand = exactText(brandKey, "brandKey", 100);
  const key = campaignKey(rawCampaignKey);
  const { rows } = await pool.query<{ id: number | string }>(
    `
      SELECT revision.id
      FROM public.dunn_lto_campaigns campaign
      JOIN public.dunn_lto_campaign_revisions revision
        ON revision.campaign_id = campaign.id
       AND revision.status = 'published'
      WHERE campaign.brand_key = $1
        AND campaign.campaign_key = $2
        AND campaign.archived_at IS NULL
      LIMIT 1
    `,
    [brand, key],
  );
  const revisionId = rows[0]?.id;
  return revisionId === undefined
    ? null
    : loadDetailByRevisionId(pool, requiredInteger(revisionId));
}

export async function createDunnLtoCampaignDraft(input: {
  brandKey: string;
  campaignKey: string;
  label: string;
  description?: string | null;
  minDate: string;
  effectiveEndDate?: string | null;
  filenamePrefix: string;
  createdByUserId: number;
  items?: DunnLtoCampaignItemInput[];
}): Promise<DunnLtoCampaignDetail> {
  const brand = exactText(input.brandKey, "brandKey", 100);
  const key = campaignKey(input.campaignKey);
  const createdByUserId = actorId(input.createdByUserId, "createdByUserId");
  const draftWithoutItems: NormalizedDraft = {
    label: normalizedText(input.label, "label", 200),
    description: optionalText(input.description, 2000),
    minDate: ymd(input.minDate, "minDate"),
    effectiveEndDate:
      input.effectiveEndDate === null || input.effectiveEndDate === undefined
        ? null
        : ymd(input.effectiveEndDate, "effectiveEndDate"),
    filenamePrefix: filenamePrefix(input.filenamePrefix),
    items: [],
  };
  if (
    draftWithoutItems.effectiveEndDate !== null &&
    draftWithoutItems.effectiveEndDate < draftWithoutItems.minDate
  ) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "effectiveEndDate must be on or after minDate",
    );
  }
  const initialDraft =
    input.items === undefined
      ? draftWithoutItems
      : normalizeDraft({
          label: draftWithoutItems.label,
          description: draftWithoutItems.description,
          minDate: draftWithoutItems.minDate,
          effectiveEndDate: draftWithoutItems.effectiveEndDate,
          filenamePrefix: draftWithoutItems.filenamePrefix,
          items: input.items,
        });

  const revisionId = await withTransaction(async (client) => {
    await client.query(
      `
        INSERT INTO public.dunn_lto_campaigns (
          brand_key,
          campaign_key,
          created_by_user_id,
          updated_by_user_id
        )
        VALUES ($1, $2, $3, $3)
        ON CONFLICT (brand_key, campaign_key) DO NOTHING
      `,
      [brand, key, createdByUserId],
    );
    const campaignResult = await client.query<{
      id: number | string;
      archived_at: Date | string | null;
    }>(
      `
        SELECT id, archived_at
        FROM public.dunn_lto_campaigns
        WHERE brand_key = $1 AND campaign_key = $2
        FOR UPDATE
      `,
      [brand, key],
    );
    const campaign = campaignResult.rows[0];
    if (!campaign) {
      throw new DunnLtoCampaignRepositoryError(
        "not_found",
        "failed to create campaign",
      );
    }
    if (campaign.archived_at !== null) {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        "an archived campaign cannot receive a new draft",
      );
    }
    const campaignId = requiredInteger(campaign.id);
    const draftResult = await client.query<{ id: number | string }>(
      `
        SELECT id
        FROM public.dunn_lto_campaign_revisions
        WHERE campaign_id = $1 AND status = 'draft'
        LIMIT 1
      `,
      [campaignId],
    );
    if (draftResult.rows[0]) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "this campaign already has a draft revision",
      );
    }
    const nextResult = await client.query<{ revision_no: number | string }>(
      `
        SELECT COALESCE(MAX(revision_no), 0) + 1 AS revision_no
        FROM public.dunn_lto_campaign_revisions
        WHERE campaign_id = $1
      `,
      [campaignId],
    );
    const revisionNo = requiredInteger(nextResult.rows[0]?.revision_no ?? 1);
    const inserted = await client.query<{ id: number | string }>(
      `
        INSERT INTO public.dunn_lto_campaign_revisions (
          campaign_id,
          revision_no,
          status,
          label,
          description,
          effective_start_date,
          effective_end_date,
          filename_prefix,
          content_hash,
          created_by_user_id,
          updated_by_user_id
        )
        VALUES ($1, $2, 'draft', $3, $4, $5::date, $6::date, $7, $8, $9, $9)
        RETURNING id
      `,
      [
        campaignId,
        revisionNo,
        initialDraft.label,
        initialDraft.description,
        initialDraft.minDate,
        initialDraft.effectiveEndDate,
        initialDraft.filenamePrefix,
        contentHash(initialDraft),
        createdByUserId,
      ],
    );
    const insertedRevisionId = requiredInteger(inserted.rows[0].id);
    await insertDraftItems(
      client,
      insertedRevisionId,
      initialDraft,
      createdByUserId,
    );
    await client.query(
      `
        UPDATE public.dunn_lto_campaigns
        SET updated_by_user_id = $2,
            updated_at = now(),
            row_version = row_version + 1
        WHERE id = $1
      `,
      [campaignId, createdByUserId],
    );
    return insertedRevisionId;
  });

  const detail = await loadDetailByRevisionId(pool, revisionId);
  if (!detail) throw new Error("created Dunn LTO draft could not be reloaded");
  return detail;
}

export async function saveDunnLtoCampaignDraft(input: {
  revisionId: number;
  expectedRowVersion: number;
  label: string;
  description?: string | null;
  minDate: string;
  effectiveEndDate?: string | null;
  filenamePrefix: string;
  items: DunnLtoCampaignItemInput[];
  updatedByUserId: number;
}): Promise<DunnLtoCampaignDetail> {
  const revisionId = positiveInteger(input.revisionId, "revisionId");
  const expectedRowVersion = positiveInteger(
    input.expectedRowVersion,
    "expectedRowVersion",
  );
  const updatedByUserId = actorId(input.updatedByUserId, "updatedByUserId");
  const draft = normalizeDraft(input);
  const hash = contentHash(draft);

  await withTransaction(async (client) => {
    const selected = await client.query<{
      campaign_id: number | string;
      status: DunnLtoRevisionStatus;
      row_version: number | string;
      archived_at: Date | string | null;
    }>(
      `
        SELECT
          revision.campaign_id,
          revision.status,
          revision.row_version,
          campaign.archived_at
        FROM public.dunn_lto_campaign_revisions revision
        JOIN public.dunn_lto_campaigns campaign ON campaign.id = revision.campaign_id
        WHERE revision.id = $1
        FOR UPDATE OF revision, campaign
      `,
      [revisionId],
    );
    const current = selected.rows[0];
    if (!current) {
      throw new DunnLtoCampaignRepositoryError(
        "not_found",
        "campaign revision not found",
      );
    }
    if (current.archived_at !== null || current.status !== "draft") {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        "only a draft on an active campaign can be saved",
      );
    }
    if (requiredInteger(current.row_version) !== expectedRowVersion) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }

    const updated = await client.query(
      `
        UPDATE public.dunn_lto_campaign_revisions
        SET label = $3,
            description = $4,
            effective_start_date = $5::date,
            effective_end_date = $6::date,
            filename_prefix = $7,
            content_hash = $8,
            updated_by_user_id = $9,
            updated_at = now(),
            row_version = row_version + 1
        WHERE id = $1
          AND status = 'draft'
          AND row_version = $2
      `,
      [
        revisionId,
        expectedRowVersion,
        draft.label,
        draft.description,
        draft.minDate,
        draft.effectiveEndDate,
        draft.filenamePrefix,
        hash,
        updatedByUserId,
      ],
    );
    if (updated.rowCount !== 1) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }

    await client.query(
      "DELETE FROM public.dunn_lto_campaign_aliases WHERE revision_id = $1",
      [revisionId],
    );
    await client.query(
      "DELETE FROM public.dunn_lto_campaign_items WHERE revision_id = $1",
      [revisionId],
    );

    await insertDraftItems(client, revisionId, draft, updatedByUserId);
    await client.query(
      `
        UPDATE public.dunn_lto_campaigns
        SET updated_by_user_id = $2,
            updated_at = now(),
            row_version = row_version + 1
        WHERE id = $1
      `,
      [requiredInteger(current.campaign_id), updatedByUserId],
    );
  });

  const detail = await loadDetailByRevisionId(pool, revisionId);
  if (!detail) throw new Error("saved Dunn LTO draft could not be reloaded");
  return detail;
}

export async function publishDunnLtoCampaignRevision(input: {
  revisionId: number;
  expectedRowVersion: number;
  publishedByUserId: number;
  reason: string;
}): Promise<DunnLtoCampaignDetail> {
  const revisionId = positiveInteger(input.revisionId, "revisionId");
  const expectedRowVersion = positiveInteger(
    input.expectedRowVersion,
    "expectedRowVersion",
  );
  const publishedByUserId = actorId(
    input.publishedByUserId,
    "publishedByUserId",
  );
  const reason = normalizedText(input.reason, "reason", 500);

  await withTransaction(async (client) => {
    const selected = await client.query<{
      campaign_id: number | string;
      status: DunnLtoRevisionStatus;
      row_version: number | string;
      archived_at: Date | string | null;
    }>(
      `
        SELECT
          revision.campaign_id,
          revision.status,
          revision.row_version,
          campaign.archived_at
        FROM public.dunn_lto_campaign_revisions revision
        JOIN public.dunn_lto_campaigns campaign ON campaign.id = revision.campaign_id
        WHERE revision.id = $1
        FOR UPDATE OF revision, campaign
      `,
      [revisionId],
    );
    const current = selected.rows[0];
    if (!current) {
      throw new DunnLtoCampaignRepositoryError(
        "not_found",
        "campaign revision not found",
      );
    }
    if (current.archived_at !== null || current.status !== "draft") {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        "only a draft on an active campaign can be published",
      );
    }
    if (requiredInteger(current.row_version) !== expectedRowVersion) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }

    const readiness = await client.query<{
      item_count: number | string;
      included_item_count: number | string;
      invalid_included_count: number | string;
      invalid_pending_count: number | string;
    }>(
      `
        SELECT
          COUNT(*)::int AS item_count,
          COUNT(*) FILTER (WHERE item.inclusion_status = 'included')::int
            AS included_item_count,
          COUNT(*) FILTER (
            WHERE item.inclusion_status = 'included'
              AND NOT EXISTS (
                SELECT 1
                FROM public.dunn_lto_campaign_aliases alias
                WHERE alias.revision_id = item.revision_id
                  AND alias.target_item_id = item.item_id
                  AND alias.status = 'approved'
              )
          )::int AS invalid_included_count,
          COUNT(*) FILTER (
            WHERE item.inclusion_status = 'pending'
              AND EXISTS (
                SELECT 1
                FROM public.dunn_lto_campaign_aliases alias
                WHERE alias.revision_id = item.revision_id
                  AND alias.target_item_id = item.item_id
                  AND alias.status = 'approved'
              )
          )::int AS invalid_pending_count
        FROM public.dunn_lto_campaign_items item
        WHERE item.revision_id = $1
      `,
      [revisionId],
    );
    const validation = readiness.rows[0];
    if (
      !validation ||
      requiredInteger(validation.item_count) === 0 ||
      requiredInteger(validation.included_item_count) === 0 ||
      requiredInteger(validation.invalid_included_count) > 0 ||
      requiredInteger(validation.invalid_pending_count) > 0
    ) {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        "campaign mappings are not ready to publish",
      );
    }

    const campaignId = requiredInteger(current.campaign_id);
    await client.query(
      `
        UPDATE public.dunn_lto_campaign_revisions
        SET status = 'superseded',
            updated_by_user_id = $2,
            updated_at = now(),
            row_version = row_version + 1
        WHERE campaign_id = $1 AND status = 'published'
      `,
      [campaignId, publishedByUserId],
    );
    const published = await client.query(
      `
        UPDATE public.dunn_lto_campaign_revisions
        SET status = 'published',
            published_by_user_id = $3,
            publish_reason = $4,
            published_at = now(),
            updated_by_user_id = $3,
            updated_at = now(),
            row_version = row_version + 1
        WHERE id = $1
          AND status = 'draft'
          AND row_version = $2
      `,
      [revisionId, expectedRowVersion, publishedByUserId, reason],
    );
    if (published.rowCount !== 1) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }
    await client.query(
      `
        UPDATE public.dunn_lto_campaigns
        SET updated_by_user_id = $2,
            updated_at = now(),
            row_version = row_version + 1
        WHERE id = $1
      `,
      [campaignId, publishedByUserId],
    );
  });

  const detail = await loadDetailByRevisionId(pool, revisionId);
  if (!detail)
    throw new Error("published Dunn LTO revision could not be reloaded");
  return detail;
}

export async function archiveDunnLtoCampaign(input: {
  campaignId: number;
  expectedRowVersion: number;
  archivedByUserId: number;
  reason: string;
}): Promise<void> {
  const campaignId = positiveInteger(input.campaignId, "campaignId");
  const expectedRowVersion = positiveInteger(
    input.expectedRowVersion,
    "expectedRowVersion",
  );
  const archivedByUserId = actorId(input.archivedByUserId, "archivedByUserId");
  const reason = normalizedText(input.reason, "reason", 500);
  const result = await pool.query(
    `
      UPDATE public.dunn_lto_campaigns
      SET archived_at = now(),
          archived_by_user_id = $3,
          archive_reason = $4,
          updated_by_user_id = $3,
          updated_at = now(),
          row_version = row_version + 1
      WHERE id = $1
        AND row_version = $2
        AND archived_at IS NULL
    `,
    [campaignId, expectedRowVersion, archivedByUserId, reason],
  );
  if (result.rowCount === 1) return;

  const existing = await pool.query<{
    row_version: number | string;
    archived_at: unknown;
  }>(
    "SELECT row_version, archived_at FROM public.dunn_lto_campaigns WHERE id = $1",
    [campaignId],
  );
  if (!existing.rows[0]) {
    throw new DunnLtoCampaignRepositoryError("not_found", "campaign not found");
  }
  if (existing.rows[0].archived_at) {
    throw new DunnLtoCampaignRepositoryError(
      "invalid_state",
      "campaign is already archived",
    );
  }
  throw new DunnLtoCampaignRepositoryError(
    "conflict",
    "campaign changed since it was loaded",
  );
}

export type RecordDunnLtoExportRunInput =
  | {
      runId?: undefined;
      revisionId: number;
      requestedByUserId: number;
      requestedByEmail?: string | null;
      startDate: string;
      endDate: string;
      status?: DunnLtoExportRunStatus;
      rowCount?: number | null;
      errorText?: string | null;
      metadata?: Record<string, unknown>;
    }
  | {
      runId: number;
      status: "succeeded" | "failed";
      rowCount?: number | null;
      errorText?: string | null;
      metadata?: Record<string, unknown>;
    };

function exportRunFromRow(row: ExportRunRow): DunnLtoExportRun {
  const metadata =
    row.metadata &&
    typeof row.metadata === "object" &&
    !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return {
    id: requiredInteger(row.id),
    campaignId: requiredInteger(row.campaign_id),
    revisionId: requiredInteger(row.revision_id),
    revisionContentHash: row.revision_content_hash,
    requestedByUserId: integer(row.requested_by_user_id),
    requestedByEmail: row.requested_by_email,
    startDate: dateOnly(row.start_date) as string,
    endDate: dateOnly(row.end_date) as string,
    status: row.status,
    rowCount: integer(row.row_count),
    errorText: row.error_text,
    metadata,
    createdAt: timestamp(row.created_at) as string,
    startedAt: timestamp(row.started_at) as string,
    finishedAt: timestamp(row.finished_at),
  };
}

const EXPORT_RUN_RETURNING = `
  id,
  campaign_id,
  revision_id,
  revision_content_hash,
  requested_by_user_id,
  requested_by_email,
  start_date::text,
  end_date::text,
  status,
  row_count,
  error_text,
  metadata,
  created_at,
  started_at,
  finished_at
`;

export async function recordDunnLtoExportRun(
  input: RecordDunnLtoExportRunInput,
): Promise<DunnLtoExportRun> {
  const metadata = input.metadata ?? {};
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "export run metadata must be an object",
    );
  }
  const rowCount =
    input.rowCount === null || input.rowCount === undefined
      ? null
      : Math.trunc(Number(input.rowCount));
  if (rowCount !== null && (!Number.isSafeInteger(rowCount) || rowCount < 0)) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "export run rowCount must be a non-negative integer",
    );
  }
  const errorText = optionalText(input.errorText, 10000);

  if (input.runId !== undefined) {
    const runId = positiveInteger(input.runId, "runId");
    const { rows } = await pool.query<ExportRunRow>(
      `
        UPDATE public.dunn_lto_export_runs
        SET status = $2,
            row_count = $3,
            error_text = $4,
            metadata = metadata || $5::jsonb,
            finished_at = now()
        WHERE id = $1 AND status = 'running'
        RETURNING ${EXPORT_RUN_RETURNING}
      `,
      [runId, input.status, rowCount, errorText, JSON.stringify(metadata)],
    );
    const row = rows[0];
    if (row) return exportRunFromRow(row);
    const existing = await pool.query<{ id: number | string }>(
      "SELECT id FROM public.dunn_lto_export_runs WHERE id = $1",
      [runId],
    );
    throw new DunnLtoCampaignRepositoryError(
      existing.rows[0] ? "conflict" : "not_found",
      existing.rows[0]
        ? "export run is already complete"
        : "export run was not found",
    );
  }

  const revisionId = positiveInteger(input.revisionId, "revisionId");
  const requestedByUserId = actorId(
    input.requestedByUserId,
    "requestedByUserId",
  );
  const requestedByEmail = optionalText(input.requestedByEmail, 320);
  const startDate = ymd(input.startDate, "startDate");
  const endDate = ymd(input.endDate, "endDate");
  if (endDate < startDate) {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "endDate must be on or after startDate",
    );
  }
  const status = input.status ?? "running";
  if (status !== "running" && status !== "succeeded" && status !== "failed") {
    throw new DunnLtoCampaignRepositoryError(
      "validation",
      "export run status is invalid",
    );
  }
  const { rows } = await pool.query<ExportRunRow>(
    `
      INSERT INTO public.dunn_lto_export_runs (
        campaign_id,
        revision_id,
        revision_content_hash,
        requested_by_user_id,
        requested_by_email,
        start_date,
        end_date,
        status,
        row_count,
        error_text,
        metadata,
        finished_at
      )
      SELECT
        revision.campaign_id,
        revision.id,
        revision.content_hash,
        $2,
        $3,
        $4::date,
        $5::date,
        $6,
        $7,
        $8,
        $9::jsonb,
        CASE WHEN $6 = 'running' THEN NULL ELSE now() END
      FROM public.dunn_lto_campaign_revisions revision
      WHERE revision.id = $1
        AND revision.status IN ('published', 'superseded')
      RETURNING ${EXPORT_RUN_RETURNING}
    `,
    [
      revisionId,
      requestedByUserId,
      requestedByEmail,
      startDate,
      endDate,
      status,
      rowCount,
      errorText,
      JSON.stringify(metadata),
    ],
  );
  const row = rows[0];
  if (!row) {
    throw new DunnLtoCampaignRepositoryError(
      "invalid_state",
      "exports can only be recorded against a published revision",
    );
  }
  return exportRunFromRow(row);
}
