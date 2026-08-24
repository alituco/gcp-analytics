import { createHash } from "node:crypto";

import { runAthenaQuery } from "../athena/athena.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const MAX_DISCOVERY_ITEMS = 250;
const MAX_DISCOVERY_DAYS = 366;
const MAX_DISCOVERY_MATCHES = 1_000;
const DISCOVERY_TIMEOUT_MS = 120_000;

export type DunnLtoDiscoveryMatch = {
  itemId: string;
  buttonName: string;
  firstBusinessDate: string | null;
  lastBusinessDate: string | null;
  rows: number;
  stores: number;
  positiveQuantityRows: number;
  quantity: number;
  netSales: string;
};

export type DunnLtoPreflightItem = {
  itemId: string;
  outputItemName: string;
  inclusionStatus: "included" | "pending";
  aliases: Array<{
    sourceItemId: string;
    buttonName: string;
    status: "pending" | "approved" | "rejected";
  }>;
};

export type DunnLtoPreflightIssue = {
  severity: "warning" | "error";
  code: string;
  message: string;
  itemId: string | null;
  buttonName: string | null;
};

export type DunnLtoPreflightResult = {
  configHash: string;
  status: "passed" | "warning" | "failed";
  workbookItemCount: number;
  approvedItemCount: number;
  approvedPairCount: number;
  pendingItemCount: number;
  issues: DunnLtoPreflightIssue[];
  pairs: Array<
    DunnLtoDiscoveryMatch & {
      outputItemName: string;
      observed: boolean;
    }
  >;
};

export class DunnLtoCampaignValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunnLtoCampaignValidationError";
  }
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function dayDistance(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  return Math.round((end - start) / 86_400_000);
}

function requireDiscoveryInput(input: {
  itemIds: readonly string[];
  startDate: string;
  endDate: string;
}): string[] {
  if (!isValidYmd(input.startDate) || !isValidYmd(input.endDate)) {
    throw new DunnLtoCampaignValidationError(
      "startDate and endDate must use YYYY-MM-DD",
    );
  }
  if (input.startDate > input.endDate) {
    throw new DunnLtoCampaignValidationError(
      "startDate must be on or before endDate",
    );
  }
  if (dayDistance(input.startDate, input.endDate) >= MAX_DISCOVERY_DAYS) {
    throw new DunnLtoCampaignValidationError(
      `discovery date range cannot exceed ${MAX_DISCOVERY_DAYS} days`,
    );
  }

  const itemIds = [...new Set(input.itemIds)];
  if (itemIds.length === 0 || itemIds.length > MAX_DISCOVERY_ITEMS) {
    throw new DunnLtoCampaignValidationError(
      `discovery requires 1-${MAX_DISCOVERY_ITEMS} item IDs`,
    );
  }
  for (const itemId of itemIds) {
    if (!/^[0-9]{1,32}$/.test(itemId)) {
      throw new DunnLtoCampaignValidationError(
        "item IDs must contain 1-32 numeric characters",
      );
    }
  }
  return itemIds;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildDunnLtoDiscoverySql(input: {
  itemIds: readonly string[];
  startDate: string;
  endDate: string;
}): string {
  const itemIds = requireDiscoveryInput(input);
  const values = itemIds
    .map((itemId) => `    (${sqlString(itemId)})`)
    .join(",\n");

  return `
WITH expected_items (item_id) AS (
  VALUES
${values}
), observed AS (
  SELECT
    CAST(p.item_id AS varchar) AS item_id,
    p.button_name,
    MIN(p.busi_date) AS first_business_date,
    MAX(p.busi_date) AS last_business_date,
    COUNT(*) AS row_count,
    COUNT(DISTINCT p.site_id) AS store_count,
    COUNT_IF(COALESCE(p.qty, 0) > 0) AS positive_quantity_rows,
    SUM(COALESCE(p.qty, 0)) AS quantity,
    SUM(
      COALESCE(p.amount, 0)
      - COALESCE(
          TRY_CAST(JSON_EXTRACT_SCALAR(p.item_json, '$.ticketDiscount') AS BIGINT),
          0
        )
      - COALESCE(
          TRY_CAST(JSON_EXTRACT_SCALAR(p.item_json, '$.itemDiscount') AS BIGINT),
          0
        )
    ) AS net_sales_cents
  FROM gcp_bronze.plum_items_latest AS p
  INNER JOIN expected_items AS e
    ON CAST(p.item_id AS varchar) = e.item_id
  WHERE p.restaurant = '${DUNN_BRAND_KEY}'
    AND p.check_status = 'Closed'
    AND p.busi_date BETWEEN DATE '${input.startDate}' AND DATE '${input.endDate}'
    AND p.button_name IS NOT NULL
    AND p.button_name <> ''
  GROUP BY CAST(p.item_id AS varchar), p.button_name
)
SELECT
  item_id,
  button_name,
  CAST(first_business_date AS varchar) AS first_business_date,
  CAST(last_business_date AS varchar) AS last_business_date,
  CAST(row_count AS varchar) AS row_count,
  CAST(store_count AS varchar) AS store_count,
  CAST(positive_quantity_rows AS varchar) AS positive_quantity_rows,
  CAST(quantity AS varchar) AS quantity,
  CAST(ROUND(net_sales_cents / 100.0, 2) AS varchar) AS net_sales
FROM observed
ORDER BY TRY_CAST(item_id AS BIGINT), item_id, button_name
LIMIT ${MAX_DISCOVERY_MATCHES + 1}
  `.trim();
}

function parseNonnegativeNumber(value: string | null, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid Dunn LTO discovery ${field}`);
  }
  return parsed;
}

function parseSignedNumber(value: string | null, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid Dunn LTO discovery ${field}`);
  }
  return parsed;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
}

export async function discoverDunnLtoMatches(input: {
  itemIds: readonly string[];
  startDate: string;
  endDate: string;
  refresh?: boolean;
}): Promise<DunnLtoDiscoveryMatch[]> {
  const rows = await runAthenaQuery(buildDunnLtoDiscoverySql(input), {
    cacheTtlSeconds: input.refresh ? 0 : 60,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
  });
  if (rows.length > MAX_DISCOVERY_MATCHES) {
    throw new Error(
      `Dunn LTO discovery returned more than ${MAX_DISCOVERY_MATCHES} matches; narrow the date range`,
    );
  }

  return rows.map((row) => {
    const itemId = row.item_id ?? "";
    const buttonName = row.button_name ?? "";
    if (!/^[0-9]{1,32}$/.test(itemId)) {
      throw new Error("Invalid Dunn LTO discovery item ID");
    }
    if (
      !buttonName.trim() ||
      buttonName.length > 200 ||
      hasControlCharacter(buttonName)
    ) {
      throw new Error("Invalid Dunn LTO discovery button name");
    }

    const firstBusinessDate = row.first_business_date;
    const lastBusinessDate = row.last_business_date;
    if (
      (firstBusinessDate !== null && !isValidYmd(firstBusinessDate)) ||
      (lastBusinessDate !== null && !isValidYmd(lastBusinessDate))
    ) {
      throw new Error("Invalid Dunn LTO discovery business date");
    }

    return {
      itemId,
      buttonName,
      firstBusinessDate,
      lastBusinessDate,
      rows: parseNonnegativeNumber(row.row_count, "row_count"),
      stores: parseNonnegativeNumber(row.store_count, "store_count"),
      positiveQuantityRows: parseNonnegativeNumber(
        row.positive_quantity_rows,
        "positive_quantity_rows",
      ),
      quantity: parseSignedNumber(row.quantity, "quantity"),
      netSales: String(row.net_sales ?? "0"),
    };
  });
}

function mappingKey(itemId: string, buttonName: string): string {
  return `${itemId}\u0000${buttonName}`;
}

export function preflightDunnLtoConfiguration(input: {
  items: readonly DunnLtoPreflightItem[];
  discoveryMatches: readonly DunnLtoDiscoveryMatch[];
}): DunnLtoPreflightResult {
  const issues: DunnLtoPreflightIssue[] = [];
  const discoveryByPair = new Map(
    input.discoveryMatches.map((match) => [
      mappingKey(match.itemId, match.buttonName),
      match,
    ]),
  );
  const approvedPairOwners = new Map<string, string>();
  const approvedItemIds = new Set<string>();
  const pairs: DunnLtoPreflightResult["pairs"] = [];

  for (const item of input.items) {
    const approvedAliases = item.aliases.filter(
      (alias) => alias.status === "approved",
    );
    if (item.inclusionStatus === "included" && approvedAliases.length === 0) {
      issues.push({
        severity: "error",
        code: "included_item_without_approved_pair",
        message: `${item.outputItemName} is included but has no approved exact POS pair.`,
        itemId: item.itemId,
        buttonName: null,
      });
    }
    if (item.inclusionStatus === "pending" && approvedAliases.length > 0) {
      issues.push({
        severity: "error",
        code: "pending_item_with_approved_pair",
        message: `${item.outputItemName} is pending but has an approved POS pair.`,
        itemId: item.itemId,
        buttonName: null,
      });
    }

    for (const alias of approvedAliases) {
      const key = mappingKey(alias.sourceItemId, alias.buttonName);
      const existingOwner = approvedPairOwners.get(key);
      if (existingOwner && existingOwner !== item.itemId) {
        issues.push({
          severity: "error",
          code: "approved_pair_conflict",
          message: "An exact POS pair maps to more than one workbook item.",
          itemId: alias.sourceItemId,
          buttonName: alias.buttonName,
        });
        continue;
      }
      approvedPairOwners.set(key, item.itemId);
      approvedItemIds.add(item.itemId);
      const observed = discoveryByPair.get(key);
      if (!observed || observed.positiveQuantityRows === 0) {
        issues.push({
          severity: "error",
          code: "approved_pair_not_observed",
          message:
            "An approved exact POS pair has no positive-quantity closed-check evidence in the preflight window.",
          itemId: alias.sourceItemId,
          buttonName: alias.buttonName,
        });
      }
      pairs.push({
        itemId: alias.sourceItemId,
        buttonName: alias.buttonName,
        outputItemName: item.outputItemName,
        observed: Boolean(observed),
        firstBusinessDate: observed?.firstBusinessDate ?? null,
        lastBusinessDate: observed?.lastBusinessDate ?? null,
        rows: observed?.rows ?? 0,
        stores: observed?.stores ?? 0,
        positiveQuantityRows: observed?.positiveQuantityRows ?? 0,
        quantity: observed?.quantity ?? 0,
        netSales: observed?.netSales ?? "0",
      });
    }
  }

  const pendingItemCount = input.items.filter(
    (item) => item.inclusionStatus === "pending",
  ).length;
  if (pendingItemCount > 0) {
    issues.push({
      severity: "warning",
      code: "partial_coverage",
      message: `${pendingItemCount} workbook item${pendingItemCount === 1 ? " is" : "s are"} still pending exact POS mappings.`,
      itemId: null,
      buttonName: null,
    });
  }
  if (pairs.length === 0) {
    issues.push({
      severity: "error",
      code: "empty_mapping",
      message: "At least one exact POS pair must be approved.",
      itemId: null,
      buttonName: null,
    });
  }

  const hashInput = input.items
    .map((item) => ({
      itemId: item.itemId,
      outputItemName: item.outputItemName,
      inclusionStatus: item.inclusionStatus,
      aliases: item.aliases
        .map((alias) => ({ ...alias }))
        .sort((a, b) =>
          mappingKey(a.sourceItemId, a.buttonName).localeCompare(
            mappingKey(b.sourceItemId, b.buttonName),
          ),
        ),
    }))
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
  const configHash = createHash("sha256")
    .update(JSON.stringify(hashInput))
    .digest("hex");
  const hasErrors = issues.some((issue) => issue.severity === "error");
  const hasWarnings = issues.some((issue) => issue.severity === "warning");

  return {
    configHash,
    status: hasErrors ? "failed" : hasWarnings ? "warning" : "passed",
    workbookItemCount: input.items.length,
    approvedItemCount: approvedItemIds.size,
    approvedPairCount: pairs.length,
    pendingItemCount,
    issues,
    pairs,
  };
}

export const dunnLtoCampaignTestUtils = {
  maxDiscoveryDays: MAX_DISCOVERY_DAYS,
  maxDiscoveryItems: MAX_DISCOVERY_ITEMS,
  maxDiscoveryMatches: MAX_DISCOVERY_MATCHES,
};
