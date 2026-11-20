import { getAccessScope } from "../accessV2/runtime";
import { athenaAccessPredicate } from "../accessV2/sqlScope";
import { runAthenaQuery } from "../athena/athena.service";

type DunnLtoExportRow = {
  business_date: string | null;
  store_id: string | null;
  item_id: string | null;
  item_name: string | null;
  quantity: string | null;
  net_sales: string | null;
};

export type DunnLtoExportMapping = Readonly<{
  itemId: string;
  buttonName: string;
  itemName: string;
}>;

export type DunnLtoExportDefinition = Readonly<{
  campaignKey: string;
  revisionId: number;
  filenamePrefix: string;
  effectiveStartDate: string;
  effectiveEndDate?: string | null;
  mappings: readonly DunnLtoExportMapping[];
}>;

export type DunnLtoStoreScope = "all" | "v2" | readonly number[];

export type DunnLtoDailyFrequencyInput = Readonly<{
  storeScope: DunnLtoStoreScope;
  definition: DunnLtoExportDefinition;
  startDate: string;
  endDate: string;
}>;

const DUNN_CANONICAL_STORE_ID_SQL = `
    CASE
      WHEN trim(p.site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(p.site_id)), '^new[0-9]+$') THEN
        lpad(
          regexp_extract(trim(p.site_id), '([0-9]+)$', 1),
          greatest(
            3,
            length(regexp_extract(trim(p.site_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN regexp_like(trim(p.site_id), '^[0-9]+$') THEN
        lpad(
          trim(p.site_id),
          greatest(3, length(trim(p.site_id))),
          '0'
        )
      ELSE trim(p.site_id)
    END
`.trim();

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a nonempty string`);
  }
  if (
    Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 31 || codePoint === 127;
    })
  ) {
    throw new Error(`${field} cannot contain control characters`);
  }
}

function assertYmd(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${field} must be a valid calendar date`);
  }
}

export function validateDunnLtoExportDefinition(
  definition: DunnLtoExportDefinition,
): void {
  if (!definition || typeof definition !== "object") {
    throw new Error("definition is required");
  }

  assertText(definition.campaignKey, "definition.campaignKey");
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(definition.campaignKey)) {
    throw new Error("definition.campaignKey is invalid");
  }
  if (
    !Number.isSafeInteger(definition.revisionId) ||
    definition.revisionId <= 0
  ) {
    throw new Error("definition.revisionId must be a positive integer");
  }
  assertText(definition.filenamePrefix, "definition.filenamePrefix");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(definition.filenamePrefix)) {
    throw new Error("definition.filenamePrefix is invalid");
  }

  assertYmd(definition.effectiveStartDate, "definition.effectiveStartDate");
  if (
    definition.effectiveEndDate !== undefined &&
    definition.effectiveEndDate !== null
  ) {
    assertYmd(definition.effectiveEndDate, "definition.effectiveEndDate");
    if (definition.effectiveStartDate > definition.effectiveEndDate) {
      throw new Error(
        "definition.effectiveStartDate must be on or before definition.effectiveEndDate",
      );
    }
  }

  if (!Array.isArray(definition.mappings) || definition.mappings.length === 0) {
    throw new Error("definition.mappings must contain at least one mapping");
  }

  const itemNameByPair = new Map<string, string>();

  definition.mappings.forEach((mapping, index) => {
    if (!mapping || typeof mapping !== "object") {
      throw new Error(`definition.mappings[${index}] is invalid`);
    }
    assertText(mapping.itemId, `definition.mappings[${index}].itemId`);
    assertText(mapping.buttonName, `definition.mappings[${index}].buttonName`);
    assertText(mapping.itemName, `definition.mappings[${index}].itemName`);

    const pairKey = `${mapping.itemId}\u0000${mapping.buttonName}`;
    const priorPairName = itemNameByPair.get(pairKey);
    if (priorPairName !== undefined) {
      if (priorPairName === mapping.itemName) {
        throw new Error(
          `duplicate exact mapping for itemId ${mapping.itemId} and buttonName ${mapping.buttonName}`,
        );
      }
      throw new Error(
        `conflicting exact mapping for itemId ${mapping.itemId} and buttonName ${mapping.buttonName}`,
      );
    }

    itemNameByPair.set(pairKey, mapping.itemName);
  });
}

function validateDunnLtoDailyFrequencyInput(
  input: DunnLtoDailyFrequencyInput,
): void {
  if (!input || typeof input !== "object") {
    throw new Error("input is required");
  }
  validateDunnLtoExportDefinition(input.definition);
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new Error("startDate must be on or before endDate");
  }
  if (input.startDate < input.definition.effectiveStartDate) {
    throw new Error(
      `startDate cannot be earlier than ${input.definition.effectiveStartDate} for ${input.definition.campaignKey}`,
    );
  }
  if (
    input.definition.effectiveEndDate &&
    input.endDate > input.definition.effectiveEndDate
  ) {
    throw new Error(
      `endDate cannot be later than ${input.definition.effectiveEndDate} for ${input.definition.campaignKey}`,
    );
  }
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildItemValues(mappings: readonly DunnLtoExportMapping[]): string {
  return `VALUES\n${mappings
    .map(
      (mapping) =>
        `    (${[mapping.itemId, mapping.buttonName, mapping.itemName]
          .map(sqlString)
          .join(", ")})`,
    )
    .join(",\n")}`;
}

function storePredicate(scope: DunnLtoStoreScope): string {
  if (scope === "all") return "TRUE";
  if (scope === "v2") {
    if (!getAccessScope("dunn_brothers"))
      throw new Error("Missing Dunn LTO export scope");
    return athenaAccessPredicate("dunn_brothers", {
      store: "p.store_number",
      identity: "number",
      date: "p.busi_date",
    });
  }
  if (
    !Array.isArray(scope) ||
    !scope.every((id) => Number.isSafeInteger(id) && id > 0)
  )
    throw new Error("Invalid Dunn LTO store numbers");
  return scope.length ? `p.store_number IN (${scope.join(", ")})` : "FALSE";
}

export function buildDunnLtoDailyFrequencySql(
  input: DunnLtoDailyFrequencyInput,
): string {
  validateDunnLtoDailyFrequencyInput(input);

  return `
WITH item_map (item_id, button_name, item_name) AS (
  ${buildItemValues(input.definition.mappings)}
),
normalized_items AS (
  SELECT
    p.*,
    ${DUNN_CANONICAL_STORE_ID_SQL} AS canonical_store_id
  FROM gcp_bronze.plum_items_latest AS p
  WHERE p.restaurant = 'dunn_brothers'
    AND p.check_status = 'Closed'
    AND p.busi_date BETWEEN DATE '${input.startDate}' AND DATE '${input.endDate}'
),
scoped_items AS (
  SELECT n.*, TRY_CAST(n.canonical_store_id AS BIGINT) AS store_number
  FROM normalized_items AS n
),
daily AS (
  SELECT
    p.busi_date AS business_date,
    p.canonical_store_id AS store_id,
    m.item_id,
    m.item_name,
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
  FROM scoped_items AS p
  INNER JOIN item_map AS m
    ON CAST(p.item_id AS varchar) = m.item_id
   AND p.button_name = m.button_name
  WHERE ${storePredicate(input.storeScope)}
  GROUP BY
    p.busi_date,
    p.canonical_store_id,
    m.item_id,
    m.item_name
)
SELECT
  CAST(business_date AS varchar) AS business_date,
  store_id,
  item_id,
  item_name,
  CAST(quantity AS varchar) AS quantity,
  CAST(ROUND(net_sales_cents / 100.0, 2) AS varchar) AS net_sales
FROM daily
ORDER BY
  business_date,
  TRY_CAST(store_id AS INTEGER),
  store_id,
  item_id
  `.trim();
}

function csvCell(value: string | null): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function rowsToCsv(rows: DunnLtoExportRow[]): string {
  const header = "business_date,store_id,item_id,item_name,quantity,net_sales";
  const lines = rows.map((row) =>
    [
      row.business_date,
      row.store_id,
      row.item_id,
      row.item_name,
      row.quantity,
      row.net_sales,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export const dunnLtoExportTestUtils = {
  canonicalStoreIdSql: DUNN_CANONICAL_STORE_ID_SQL,
  rowsToCsv,
};

export async function buildDunnLtoDailyFrequencyCsv(
  input: DunnLtoDailyFrequencyInput,
): Promise<{ csv: string; rowCount: number }> {
  const rows = (await runAthenaQuery(
    buildDunnLtoDailyFrequencySql(input),
  )) as DunnLtoExportRow[];

  return {
    csv: rowsToCsv(rows),
    rowCount: rows.length,
  };
}
