import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();

import {
  getBrandStoresByIdNums,
  listCogsAttributionExclusions,
  normalizeButtonName,
  normalizeItemId,
  pruneStaleFactStoreDayItemSales,
  resolveMappedStandalonePricesForSales,
  upsertFactStoreDayItemSales,
} from "../repositories/cogs.repo";
import { runAthenaQuery } from "../services/athena/athena.service";
import {
  allocateLargestRemainder,
  allocateMappedWeightedCombo,
  allocatePartiallyMappedWeightedCombo,
} from "../services/cogs/comboAttribution";

const BRAND_KEY = process.env.COGS_BRAND_KEY ?? "rusty_taco";
const SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest_v2";
const ATHENA_ITEMS_TABLE =
  process.env.COGS_ATHENA_ITEMS_TABLE ?? "gcp_bronze.plum_items_latest";
const CHUNK_SIZE = Number.parseInt(
  process.env.COGS_SALES_SYNC_CHUNK_SIZE ?? "5000",
  10,
);

type ComboAttributionMode =
  | "legacy_even_split"
  | "mapped_weighted"
  | "partial_weighted_keep_parent";

const COMBO_ATTRIBUTION_MODE_RAW = String(
  process.env.COGS_COMBO_ATTRIBUTION_MODE ?? "legacy_even_split",
)
  .trim()
  .toLowerCase();

const COMBO_ATTRIBUTION_MODE: ComboAttributionMode =
  COMBO_ATTRIBUTION_MODE_RAW === "mapped_weighted"
    ? "mapped_weighted"
    : COMBO_ATTRIBUTION_MODE_RAW === "partial_weighted_keep_parent"
      ? "partial_weighted_keep_parent"
      : "legacy_even_split";

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toYmd(d);
}

function resolveDateRange(): { startDate: string; endDate: string } {
  const argStart = (process.argv[2] ?? "").trim();
  const argEnd = (process.argv[3] ?? "").trim();

  if (argStart && argEnd) {
    if (!isYmd(argStart) || !isYmd(argEnd)) {
      throw new Error(
        "Usage: npm run cogs:sync-sales -- YYYY-MM-DD YYYY-MM-DD",
      );
    }
    if (argStart > argEnd) {
      throw new Error("startDate cannot be greater than endDate");
    }
    return { startDate: argStart, endDate: argEnd };
  }

  const yesterday = addDays(toYmd(new Date()), -1);
  return {
    startDate: yesterday,
    endDate: yesterday,
  };
}

function toInt(value: string | null | undefined): number {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : 0;
}

function toNullableInt(value: string | null | undefined): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) ? n : null;
}

function chunk<T>(arr: T[], size: number): T[][] {
  if (size <= 0) return [arr];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

function sqlString(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

type ExclusionPair = {
  itemId: string;
  buttonNameNorm: string;
};

type AthenaLegacyAggRow = {
  storeIdNum: number;
  businessDate: string;
  itemId: string;
  buttonNameNorm: string;
  qtySold: number;
  rawNetSalesCents: number;
  attributedNetSalesCents: number;
  isComboChild: boolean;
  isComboParent: boolean;
};

type AthenaLineRow = {
  storeIdNum: number;
  businessDate: string;
  itemId: string;
  buttonNameNorm: string;
  checkKey: string;
  jn: number | null;
  pjn: number | null;
  qtySoldLine: number;
  rawSalesCentsLine: number;
  parentAmountCents: number;
  isComboChild: boolean;
  isComboParent: boolean;
};

type LineRowWithStore = AthenaLineRow & {
  storeId: number;
  attributedSalesCentsLine: number;
};

type FactRowInput = {
  storeId: number;
  businessDate: string;
  itemId: string;
  buttonNameNorm: string;
  qtySold: number;
  rawNetSalesCents: number;
  attributedNetSalesCents: number;
  netSalesCents: number;
  isComboChild: boolean;
  isComboParent: boolean;
};

function buildExcludedPairsCte(excludedPairs: ExclusionPair[]): string {
  if (excludedPairs.length === 0) {
    return `
excluded_pairs AS (
  SELECT
    CAST(NULL AS varchar) AS item_id,
    CAST(NULL AS varchar) AS button_name_norm
  WHERE false
)`.trim();
  }

  const valuesSql = excludedPairs
    .map(
      (pair) =>
        `(${sqlString(pair.itemId)}, ${sqlString(pair.buttonNameNorm)})`,
    )
    .join(",\n    ");

  return `
excluded_pairs AS (
  SELECT item_id, button_name_norm
  FROM (
    VALUES
    ${valuesSql}
  ) AS t(item_id, button_name_norm)
)`.trim();
}

function buildAthenaLegacySql(
  startDate: string,
  endDate: string,
  excludedPairs: ExclusionPair[],
): string {
  const excludedPairsCteSql = buildExcludedPairsCte(excludedPairs);

  return `
WITH base AS (
  SELECT
    TRY_CAST(
      COALESCE(
        NULLIF(REGEXP_REPLACE(CAST(site_id AS varchar), '^0+', ''), ''),
        '0'
      ) AS integer
    ) AS store_id_num,
    CAST(busi_date AS date) AS business_date,
    COALESCE(NULLIF(TRIM(CAST(item_id AS varchar)), ''), '') AS item_id,
    LOWER(TRIM(COALESCE(CAST(button_name AS varchar), ''))) AS button_name_norm,
    COALESCE(
      CASE
        WHEN COALESCE(
          NULLIF(TRIM(CAST(check_num AS varchar)), ''),
          NULLIF(TRIM(CAST(order_num AS varchar)), '')
        ) IS NOT NULL
        THEN CONCAT(
          COALESCE(TRIM(CAST(site_id AS varchar)), ''),
          '|',
          CAST(CAST(busi_date AS date) AS varchar),
          '|check|',
          COALESCE(
            NULLIF(TRIM(CAST(check_num AS varchar)), ''),
            NULLIF(TRIM(CAST(order_num AS varchar)), '')
          )
        )
      END,
      CASE
        WHEN NULLIF(TRIM(CAST(timeslip_id AS varchar)), '') IS NOT NULL
        THEN CONCAT(
          COALESCE(TRIM(CAST(site_id AS varchar)), ''),
          '|',
          CAST(CAST(busi_date AS date) AS varchar),
          '|timeslip|',
          TRIM(CAST(timeslip_id AS varchar))
        )
      END
    ) AS check_key,
    TRY_CAST(
      COALESCE(
        NULLIF(TRIM(CAST(item_jn AS varchar)), ''),
        json_extract_scalar(item_json, '$.jn')
      ) AS integer
    ) AS jn,
    TRY_CAST(json_extract_scalar(item_json, '$.pjn') AS integer) AS pjn,
    COALESCE(
      TRY_CAST(qty AS bigint),
      TRY_CAST(json_extract_scalar(item_json, '$.qty') AS bigint),
      TRY_CAST(json_extract_scalar(item_json, '$.quantity') AS bigint),
      0
    ) AS qty_sold_line,
    COALESCE(TRY_CAST(amount AS bigint), 0) AS raw_sales_cents_line
  FROM ${ATHENA_ITEMS_TABLE}
  WHERE restaurant = '${BRAND_KEY}'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND COALESCE(TRY_CAST(amount AS bigint), 0) >= 0
),
${excludedPairsCteSql},
filtered AS (
  SELECT b.*
  FROM base b
  LEFT JOIN excluded_pairs x
    ON (x.item_id = b.item_id OR x.item_id = '')
   AND x.button_name_norm = b.button_name_norm
  WHERE b.store_id_num IS NOT NULL
    AND b.business_date IS NOT NULL
    AND b.button_name_norm <> ''
    AND x.item_id IS NULL
),
parent_amounts AS (
  SELECT
    store_id_num,
    business_date,
    check_key,
    jn,
    SUM(raw_sales_cents_line) AS parent_amount_cents
  FROM filtered
  WHERE jn IS NOT NULL
    AND pjn IS NULL
  GROUP BY 1, 2, 3, 4
),
parent_child_units AS (
  SELECT
    store_id_num,
    business_date,
    check_key,
    pjn AS parent_jn,
    SUM(CASE WHEN qty_sold_line > 0 THEN qty_sold_line ELSE 1 END) AS total_child_units
  FROM filtered
  WHERE pjn IS NOT NULL
  GROUP BY 1, 2, 3, 4
),
combo_parent_flags AS (
  SELECT DISTINCT
    store_id_num,
    business_date,
    check_key,
    pjn AS parent_jn
  FROM filtered
  WHERE pjn IS NOT NULL
),
rows_enriched AS (
  SELECT
    f.store_id_num,
    f.business_date,
    f.item_id,
    f.button_name_norm,
    f.qty_sold_line,
    f.raw_sales_cents_line,
    CASE WHEN f.pjn IS NOT NULL THEN 1 ELSE 0 END AS is_combo_child_int,
    CASE WHEN cpf.parent_jn IS NOT NULL THEN 1 ELSE 0 END AS is_combo_parent_int,
    CASE
      WHEN f.raw_sales_cents_line > 0 THEN CAST(f.raw_sales_cents_line AS double)
      WHEN f.pjn IS NOT NULL
        AND COALESCE(pa.parent_amount_cents, 0) > 0
        AND COALESCE(pcu.total_child_units, 0) > 0
      THEN
        CAST(pa.parent_amount_cents AS double)
        * CAST(CASE WHEN f.qty_sold_line > 0 THEN f.qty_sold_line ELSE 1 END AS double)
        / CAST(pcu.total_child_units AS double)
      ELSE CAST(f.raw_sales_cents_line AS double)
    END AS attributed_sales_cents_line
  FROM filtered f
  LEFT JOIN parent_amounts pa
    ON pa.store_id_num = f.store_id_num
   AND pa.business_date = f.business_date
   AND pa.check_key = f.check_key
   AND pa.jn = f.pjn
  LEFT JOIN parent_child_units pcu
    ON pcu.store_id_num = f.store_id_num
   AND pcu.business_date = f.business_date
   AND pcu.check_key = f.check_key
   AND pcu.parent_jn = f.pjn
  LEFT JOIN combo_parent_flags cpf
    ON cpf.store_id_num = f.store_id_num
   AND cpf.business_date = f.business_date
   AND cpf.check_key = f.check_key
   AND cpf.parent_jn = f.jn
)
SELECT
  store_id_num,
  business_date,
  item_id,
  button_name_norm,
  COALESCE(SUM(qty_sold_line), 0) AS qty_sold,
  COALESCE(SUM(raw_sales_cents_line), 0) AS raw_net_sales_cents,
  COALESCE(CAST(ROUND(SUM(attributed_sales_cents_line), 0) AS bigint), 0) AS attributed_net_sales_cents,
  CAST(MAX(is_combo_child_int) AS integer) AS is_combo_child,
  CAST(MAX(is_combo_parent_int) AS integer) AS is_combo_parent
FROM rows_enriched
GROUP BY 1, 2, 3, 4
`.trim();
}

function buildAthenaLineSql(
  startDate: string,
  endDate: string,
  excludedPairs: ExclusionPair[],
): string {
  const excludedPairsCteSql = buildExcludedPairsCte(excludedPairs);

  return `
WITH base AS (
  SELECT
    TRY_CAST(
      COALESCE(
        NULLIF(REGEXP_REPLACE(CAST(site_id AS varchar), '^0+', ''), ''),
        '0'
      ) AS integer
    ) AS store_id_num,
    CAST(busi_date AS date) AS business_date,
    COALESCE(NULLIF(TRIM(CAST(item_id AS varchar)), ''), '') AS item_id,
    LOWER(TRIM(COALESCE(CAST(button_name AS varchar), ''))) AS button_name_norm,
    COALESCE(
      CASE
        WHEN COALESCE(
          NULLIF(TRIM(CAST(check_num AS varchar)), ''),
          NULLIF(TRIM(CAST(order_num AS varchar)), '')
        ) IS NOT NULL
        THEN CONCAT(
          COALESCE(TRIM(CAST(site_id AS varchar)), ''),
          '|',
          CAST(CAST(busi_date AS date) AS varchar),
          '|check|',
          COALESCE(
            NULLIF(TRIM(CAST(check_num AS varchar)), ''),
            NULLIF(TRIM(CAST(order_num AS varchar)), '')
          )
        )
      END,
      CASE
        WHEN NULLIF(TRIM(CAST(timeslip_id AS varchar)), '') IS NOT NULL
        THEN CONCAT(
          COALESCE(TRIM(CAST(site_id AS varchar)), ''),
          '|',
          CAST(CAST(busi_date AS date) AS varchar),
          '|timeslip|',
          TRIM(CAST(timeslip_id AS varchar))
        )
      END
    ) AS check_key,
    TRY_CAST(
      COALESCE(
        NULLIF(TRIM(CAST(item_jn AS varchar)), ''),
        json_extract_scalar(item_json, '$.jn')
      ) AS integer
    ) AS jn,
    TRY_CAST(json_extract_scalar(item_json, '$.pjn') AS integer) AS pjn,
    COALESCE(
      TRY_CAST(qty AS bigint),
      TRY_CAST(json_extract_scalar(item_json, '$.qty') AS bigint),
      TRY_CAST(json_extract_scalar(item_json, '$.quantity') AS bigint),
      0
    ) AS qty_sold_line,
    COALESCE(TRY_CAST(amount AS bigint), 0) AS raw_sales_cents_line
  FROM ${ATHENA_ITEMS_TABLE}
  WHERE restaurant = '${BRAND_KEY}'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND COALESCE(TRY_CAST(amount AS bigint), 0) >= 0
),
${excludedPairsCteSql},
filtered AS (
  SELECT b.*
  FROM base b
  LEFT JOIN excluded_pairs x
    ON (x.item_id = b.item_id OR x.item_id = '')
   AND x.button_name_norm = b.button_name_norm
  WHERE b.store_id_num IS NOT NULL
    AND b.business_date IS NOT NULL
    AND b.button_name_norm <> ''
    AND x.item_id IS NULL
),
parent_amounts AS (
  SELECT
    store_id_num,
    business_date,
    check_key,
    jn,
    SUM(raw_sales_cents_line) AS parent_amount_cents
  FROM filtered
  WHERE jn IS NOT NULL
    AND pjn IS NULL
  GROUP BY 1, 2, 3, 4
),
combo_parent_flags AS (
  SELECT DISTINCT
    store_id_num,
    business_date,
    check_key,
    pjn AS parent_jn
  FROM filtered
  WHERE pjn IS NOT NULL
)
SELECT
  f.store_id_num,
  f.business_date,
  f.item_id,
  f.button_name_norm,
  f.check_key,
  f.jn,
  f.pjn,
  f.qty_sold_line,
  f.raw_sales_cents_line,
  COALESCE(pa.parent_amount_cents, 0) AS parent_amount_cents,
  CASE WHEN f.pjn IS NOT NULL THEN 1 ELSE 0 END AS is_combo_child,
  CASE WHEN cpf.parent_jn IS NOT NULL THEN 1 ELSE 0 END AS is_combo_parent
FROM filtered f
LEFT JOIN parent_amounts pa
  ON pa.store_id_num = f.store_id_num
 AND pa.business_date = f.business_date
 AND pa.check_key = f.check_key
 AND pa.jn = f.pjn
LEFT JOIN combo_parent_flags cpf
  ON cpf.store_id_num = f.store_id_num
 AND cpf.business_date = f.business_date
 AND cpf.check_key = f.check_key
 AND cpf.parent_jn = f.jn
`.trim();
}

function parseLegacyRows(
  rawRows: Record<string, string | null>[],
): AthenaLegacyAggRow[] {
  return rawRows
    .map((row) => ({
      storeIdNum: toInt(row.store_id_num),
      businessDate: String(row.business_date ?? "").slice(0, 10),
      itemId: normalizeItemId(String(row.item_id ?? "")) ?? "",
      buttonNameNorm: normalizeButtonName(String(row.button_name_norm ?? "")),
      qtySold: toInt(row.qty_sold),
      rawNetSalesCents: toInt(row.raw_net_sales_cents),
      attributedNetSalesCents: toInt(row.attributed_net_sales_cents),
      isComboChild: toInt(row.is_combo_child) > 0,
      isComboParent: toInt(row.is_combo_parent) > 0,
    }))
    .filter(
      (row) =>
        row.storeIdNum > 0 &&
        isYmd(row.businessDate) &&
        row.buttonNameNorm.length > 0,
    );
}

function parseLineRows(
  rawRows: Record<string, string | null>[],
): AthenaLineRow[] {
  return rawRows
    .map((row) => ({
      storeIdNum: toInt(row.store_id_num),
      businessDate: String(row.business_date ?? "").slice(0, 10),
      itemId: normalizeItemId(String(row.item_id ?? "")) ?? "",
      buttonNameNorm: normalizeButtonName(String(row.button_name_norm ?? "")),
      checkKey: String(row.check_key ?? "").trim(),
      jn: toNullableInt(row.jn),
      pjn: toNullableInt(row.pjn),
      qtySoldLine: toInt(row.qty_sold_line),
      rawSalesCentsLine: toInt(row.raw_sales_cents_line),
      parentAmountCents: toInt(row.parent_amount_cents),
      isComboChild: toInt(row.is_combo_child) > 0,
      isComboParent: toInt(row.is_combo_parent) > 0,
    }))
    .filter(
      (row) =>
        row.storeIdNum > 0 &&
        isYmd(row.businessDate) &&
        row.buttonNameNorm.length > 0,
    );
}

function comboGroupKey(input: {
  storeId: number;
  businessDate: string;
  checkKey: string;
  parentJn: number;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.checkKey}|${input.parentJn}`;
}

function comboParentKey(input: {
  storeId: number;
  businessDate: string;
  checkKey: string;
  jn: number;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.checkKey}|${input.jn}`;
}

function lineLookupKey(input: {
  storeId: number;
  businessDate: string;
  itemId: string;
  buttonNameNorm: string;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.itemId}|${input.buttonNameNorm}`;
}

function applyParentAttributedCents(input: {
  lineRows: LineRowWithStore[];
  parentIndexes: number[];
  totalAttributedCents: number;
}) {
  const totalAttributedCents = Math.max(
    0,
    Math.trunc(input.totalAttributedCents),
  );
  if (input.parentIndexes.length === 0) return;

  if (totalAttributedCents <= 0) {
    for (const index of input.parentIndexes) {
      input.lineRows[index].attributedSalesCentsLine = 0;
    }
    return;
  }

  const allocations = allocateLargestRemainder({
    totalCents: totalAttributedCents,
    weightedValues: input.parentIndexes.map((index, idx) => ({
      lineId: String(idx),
      weightedValue: Math.max(
        1,
        Math.trunc(input.lineRows[index].rawSalesCentsLine),
      ),
    })),
  });

  if (!allocations) {
    for (const index of input.parentIndexes) {
      input.lineRows[index].attributedSalesCentsLine = 0;
    }
    input.lineRows[input.parentIndexes[0]].attributedSalesCentsLine =
      totalAttributedCents;
    return;
  }

  for (let idx = 0; idx < input.parentIndexes.length; idx += 1) {
    const index = input.parentIndexes[idx];
    input.lineRows[index].attributedSalesCentsLine =
      allocations.get(String(idx)) ?? 0;
  }
}

async function buildLegacyUpsertRows(input: {
  startDate: string;
  endDate: string;
  excludedPairs: ExclusionPair[];
}): Promise<{
  upsertRows: FactRowInput[];
  rawRowCount: number;
  parsedRowCount: number;
}> {
  const sql = buildAthenaLegacySql(
    input.startDate,
    input.endDate,
    input.excludedPairs,
  );
  const rawRows = await runAthenaQuery(sql);
  const parsedRows = parseLegacyRows(rawRows);

  if (parsedRows.length === 0) {
    return { upsertRows: [], rawRowCount: rawRows.length, parsedRowCount: 0 };
  }

  const storeIds = [...new Set(parsedRows.map((row) => row.storeIdNum))].sort(
    (a, b) => a - b,
  );
  const stores = await getBrandStoresByIdNums(BRAND_KEY, storeIds);
  const storeIdByNum = new Map(
    stores.map((store) => [store.store_id_num, store.store_id]),
  );

  const upsertRows: FactRowInput[] = parsedRows
    .map((row) => {
      const storeId = storeIdByNum.get(row.storeIdNum);
      if (!storeId) return null;
      return {
        storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
        qtySold: row.qtySold,
        rawNetSalesCents: row.rawNetSalesCents,
        attributedNetSalesCents: row.attributedNetSalesCents,
        netSalesCents: row.attributedNetSalesCents,
        isComboChild: row.isComboChild,
        isComboParent: row.isComboParent,
      };
    })
    .filter((row): row is FactRowInput => row !== null);

  return {
    upsertRows,
    rawRowCount: rawRows.length,
    parsedRowCount: parsedRows.length,
  };
}

async function buildMappedWeightedUpsertRows(input: {
  startDate: string;
  endDate: string;
  excludedPairs: ExclusionPair[];
  mode: Exclude<ComboAttributionMode, "legacy_even_split">;
}): Promise<{
  upsertRows: FactRowInput[];
  rawRowCount: number;
  parsedRowCount: number;
  comboGroups: number;
  weightedAppliedGroups: number;
  skippedGroups: number;
}> {
  const sql = buildAthenaLineSql(
    input.startDate,
    input.endDate,
    input.excludedPairs,
  );
  const rawRows = await runAthenaQuery(sql);
  const parsedRows = parseLineRows(rawRows);

  if (parsedRows.length === 0) {
    return {
      upsertRows: [],
      rawRowCount: rawRows.length,
      parsedRowCount: 0,
      comboGroups: 0,
      weightedAppliedGroups: 0,
      skippedGroups: 0,
    };
  }

  const storeIds = [...new Set(parsedRows.map((row) => row.storeIdNum))].sort(
    (a, b) => a - b,
  );
  const stores = await getBrandStoresByIdNums(BRAND_KEY, storeIds);
  const storeIdByNum = new Map(
    stores.map((store) => [store.store_id_num, store.store_id]),
  );

  const lineRows: LineRowWithStore[] = parsedRows
    .map((row) => {
      const storeId = storeIdByNum.get(row.storeIdNum);
      if (!storeId) return null;
      return {
        ...row,
        storeId,
        attributedSalesCentsLine: row.rawSalesCentsLine,
      };
    })
    .filter((row): row is LineRowWithStore => row !== null);

  if (lineRows.length === 0) {
    return {
      upsertRows: [],
      rawRowCount: rawRows.length,
      parsedRowCount: parsedRows.length,
      comboGroups: 0,
      weightedAppliedGroups: 0,
      skippedGroups: 0,
    };
  }

  const comboChildrenByGroup = new Map<string, number[]>();
  const parentIndexesByKey = new Map<string, number[]>();

  for (let i = 0; i < lineRows.length; i += 1) {
    const row = lineRows[i];

    if (row.jn !== null && row.pjn === null && row.checkKey) {
      const parentKey = comboParentKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        checkKey: row.checkKey,
        jn: row.jn,
      });
      const current = parentIndexesByKey.get(parentKey) ?? [];
      current.push(i);
      parentIndexesByKey.set(parentKey, current);
    }

    if (row.pjn !== null && row.checkKey) {
      const groupKey = comboGroupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        checkKey: row.checkKey,
        parentJn: row.pjn,
      });
      const current = comboChildrenByGroup.get(groupKey) ?? [];
      current.push(i);
      comboChildrenByGroup.set(groupKey, current);
    }
  }

  const comboChildrenKeys = new Map<
    string,
    {
      storeId: number;
      businessDate: string;
      itemId: string;
      buttonNameNorm: string;
    }
  >();

  for (const indexes of comboChildrenByGroup.values()) {
    for (const index of indexes) {
      const row = lineRows[index];
      const key = lineLookupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
      });
      if (!comboChildrenKeys.has(key)) {
        comboChildrenKeys.set(key, {
          storeId: row.storeId,
          businessDate: row.businessDate,
          itemId: row.itemId,
          buttonNameNorm: row.buttonNameNorm,
        });
      }
    }
  }

  const resolvedRows = new Map<
    string,
    { cogsItemId: number | null; sellingPriceCents: number | null }
  >();

  const comboChildLookupRows = [...comboChildrenKeys.values()];
  if (comboChildLookupRows.length > 0) {
    const lookupBatches = chunk(comboChildLookupRows, Math.max(1, CHUNK_SIZE));
    for (const lookupBatch of lookupBatches) {
      const batchResolved = await resolveMappedStandalonePricesForSales({
        brandKey: BRAND_KEY,
        sourceSystem: SOURCE_SYSTEM,
        rows: lookupBatch,
      });
      for (const resolved of batchResolved) {
        const key = lineLookupKey({
          storeId: resolved.store_id,
          businessDate: resolved.business_date,
          itemId: resolved.item_id,
          buttonNameNorm: resolved.button_name_norm,
        });
        resolvedRows.set(key, {
          cogsItemId: resolved.cogs_item_id,
          sellingPriceCents: resolved.selling_price_cents,
        });
      }
    }
  }

  let weightedAppliedGroups = 0;
  let skippedGroups = 0;

  for (const [groupKey, indexes] of comboChildrenByGroup.entries()) {
    const children = indexes.map((index) => lineRows[index]);
    const parentAmountCents = children.reduce(
      (max, row) => Math.max(max, row.parentAmountCents),
      0,
    );

    const childInputs = children.map((row, idx) => {
      const key = lineLookupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
      });
      const resolved = resolvedRows.get(key);
      return {
        lineId: String(idx),
        qtySold: row.qtySoldLine,
        isMapped: (resolved?.cogsItemId ?? null) !== null,
        standalonePriceCents: resolved?.sellingPriceCents ?? null,
      };
    });

    const strictAllocations =
      input.mode === "mapped_weighted"
        ? allocateMappedWeightedCombo({
            parentAmountCents,
            children: childInputs,
          })
        : null;

    const partialAllocations =
      input.mode === "partial_weighted_keep_parent"
        ? allocatePartiallyMappedWeightedCombo({
            parentAmountCents,
            children: childInputs,
          })
        : null;

    const childAllocations =
      input.mode === "mapped_weighted"
        ? strictAllocations
        : (partialAllocations?.childAllocations ?? null);

    if (!childAllocations) {
      skippedGroups += 1;
      continue;
    }

    for (let idx = 0; idx < children.length; idx += 1) {
      const allocated = childAllocations.get(String(idx));
      if (allocated !== undefined) {
        lineRows[indexes[idx]].attributedSalesCentsLine = allocated;
      }
    }

    const parts = groupKey.split("|");
    const parentJn = Number.parseInt(parts[parts.length - 1] ?? "", 10);
    if (Number.isFinite(parentJn)) {
      const parentKey = comboParentKey({
        storeId: children[0].storeId,
        businessDate: children[0].businessDate,
        checkKey: children[0].checkKey,
        jn: parentJn,
      });
      const parentIndexes = parentIndexesByKey.get(parentKey) ?? [];

      const parentAttributedCents =
        input.mode === "mapped_weighted"
          ? 0
          : (partialAllocations?.parentRemainderCents ?? 0);

      applyParentAttributedCents({
        lineRows,
        parentIndexes,
        totalAttributedCents: parentAttributedCents,
      });
    }

    weightedAppliedGroups += 1;
  }

  const aggregated = new Map<string, FactRowInput>();

  for (const row of lineRows) {
    const key = `${row.storeId}|${row.businessDate}|${row.itemId}|${row.buttonNameNorm}`;
    const current = aggregated.get(key);
    if (!current) {
      aggregated.set(key, {
        storeId: row.storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
        qtySold: row.qtySoldLine,
        rawNetSalesCents: row.rawSalesCentsLine,
        attributedNetSalesCents: row.attributedSalesCentsLine,
        netSalesCents: row.attributedSalesCentsLine,
        isComboChild: row.isComboChild,
        isComboParent: row.isComboParent,
      });
      continue;
    }

    current.qtySold += row.qtySoldLine;
    current.rawNetSalesCents += row.rawSalesCentsLine;
    current.attributedNetSalesCents += row.attributedSalesCentsLine;
    current.netSalesCents = current.attributedNetSalesCents;
    current.isComboChild = current.isComboChild || row.isComboChild;
    current.isComboParent = current.isComboParent || row.isComboParent;
  }

  return {
    upsertRows: [...aggregated.values()],
    rawRowCount: rawRows.length,
    parsedRowCount: parsedRows.length,
    comboGroups: comboChildrenByGroup.size,
    weightedAppliedGroups,
    skippedGroups,
  };
}

export type CogsItemSalesSyncResult = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  rawRows: number;
  parsedRows: number;
  upsertRows: number;
  affectedRows: number;
};

export async function syncCogsItemSalesRange(input: {
  startDate: string;
  endDate: string;
}): Promise<CogsItemSalesSyncResult> {
  const { startDate, endDate } = input;
  const syncStartedAt = new Date();
  if (!isYmd(startDate) || !isYmd(endDate) || startDate > endDate) {
    throw new Error("Invalid COGS item sales sync date range");
  }

  console.log(
    `[cogs:sync-sales] start brand=${BRAND_KEY} source=${SOURCE_SYSTEM} range=${startDate}..${endDate} mode=${COMBO_ATTRIBUTION_MODE}`,
  );

  const exclusions = await listCogsAttributionExclusions({
    brandKey: BRAND_KEY,
    sourceSystem: SOURCE_SYSTEM,
    limit: 20000,
  });

  const excludedPairs: ExclusionPair[] = exclusions
    .map((row) => ({
      itemId: normalizeItemId(row.item_id) ?? "",
      buttonNameNorm: normalizeButtonName(row.button_name_norm),
    }))
    .filter((row) => row.buttonNameNorm.length > 0);

  if (excludedPairs.length > 0) {
    console.log(
      `[cogs:sync-sales] loaded attribution exclusions=${excludedPairs.length}`,
    );
  }

  const result =
    COMBO_ATTRIBUTION_MODE === "legacy_even_split"
      ? await buildLegacyUpsertRows({ startDate, endDate, excludedPairs })
      : await buildMappedWeightedUpsertRows({
          startDate,
          endDate,
          excludedPairs,
          mode: COMBO_ATTRIBUTION_MODE,
        });

  const upsertRows = result.upsertRows;

  if (upsertRows.length === 0) {
    console.log(
      `[cogs:sync-sales] no rows to upsert raw_rows=${result.rawRowCount} parsed_rows=${result.parsedRowCount}`,
    );
    return {
      brandKey: BRAND_KEY,
      sourceSystem: SOURCE_SYSTEM,
      startDate,
      endDate,
      rawRows: result.rawRowCount,
      parsedRows: result.parsedRowCount,
      upsertRows: 0,
      affectedRows: 0,
    };
  }

  const batches = chunk(upsertRows, Math.max(1, CHUNK_SIZE));
  let totalUpserted = 0;
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i];
    const count = await upsertFactStoreDayItemSales({
      brandKey: BRAND_KEY,
      sourceSystem: SOURCE_SYSTEM,
      rows: batch,
    });
    totalUpserted += count;
    if ((i + 1) % 10 === 0 || i === batches.length - 1) {
      console.log(
        `[cogs:sync-sales] upserted batch ${i + 1}/${batches.length}`,
      );
    }
  }

  const staleRowsDeleted = await pruneStaleFactStoreDayItemSales({
    brandKey: BRAND_KEY,
    sourceSystem: SOURCE_SYSTEM,
    startDate,
    endDate,
    loadedBefore: syncStartedAt,
  });

  if (COMBO_ATTRIBUTION_MODE !== "legacy_even_split") {
    const weighted = result as Awaited<
      ReturnType<typeof buildMappedWeightedUpsertRows>
    >;
    console.log(
      `[cogs:sync-sales] weighted_combo_summary mode=${COMBO_ATTRIBUTION_MODE} groups=${weighted.comboGroups} applied=${weighted.weightedAppliedGroups} skipped=${weighted.skippedGroups}`,
    );
  }

  console.log(
    `[cogs:sync-sales] done raw_rows=${result.rawRowCount} parsed_rows=${result.parsedRowCount} upsert_rows=${upsertRows.length} db_affected=${totalUpserted} stale_rows_deleted=${staleRowsDeleted}`,
  );

  return {
    brandKey: BRAND_KEY,
    sourceSystem: SOURCE_SYSTEM,
    startDate,
    endDate,
    rawRows: result.rawRowCount,
    parsedRows: result.parsedRowCount,
    upsertRows: upsertRows.length,
    affectedRows: totalUpserted,
  };
}

async function main() {
  await syncCogsItemSalesRange(resolveDateRange());
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[cogs:sync-sales] failed", error);
    process.exit(1);
  });
}
