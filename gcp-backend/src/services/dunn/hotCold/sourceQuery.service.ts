import { runAthenaQuery } from "../../athena/athena.service";
import {
  DUNN_COLD_MODIFIER_NAMES,
  DUNN_HOT_MODIFIER_NAMES,
  DUNN_KNOWN_NON_BEVERAGE_ITEMS,
} from "./modifiers";

export type DunnHotColdRule = Readonly<{
  itemId: string;
  buttonName: string;
  drinkName: string | null;
  classification: "hot" | "cold" | "variable" | "excluded";
}>;

export type DunnHotColdSourceRow = Readonly<{
  businessDate: string;
  storeIdNum: number;
  receiptKey: string;
  itemJn: string;
  itemId: string;
  itemName: string;
  drinkName: string | null;
  classification: "hot" | "cold" | "unclassified";
  classificationMethod:
    | "explicit_hot"
    | "explicit_cold"
    | "fixed_rule"
    | "variable_missing_modifier"
    | "conflicting_modifiers"
    | "unmapped";
  quantity: number;
  parentNetSalesCents: number;
  modifierNetSalesCents: number;
  sourceIngestedAt: string | null;
}>;

export type DunnHotColdSourceReadiness = Readonly<{
  sourceDayCount: number;
  sourceRowCount: number;
  sourceConflictingPhysicalKeyCount: number;
  sourceMaxIngestedAt: string | null;
}>;

/**
 * Rules-independent source evidence retained in a local range snapshot.
 * Classification deliberately happens after download so mapping changes can
 * be replayed without another Athena scan.
 */
export type DunnHotColdRawSourceRow = Readonly<{
  businessDate: string;
  storeIdNum: number;
  checkNum: string;
  orderNum: string;
  timeslipId: string;
  itemJn: string | null;
  parentJn: string | null;
  itemId: string;
  itemName: string;
  quantity: number;
  netSalesCents: number;
  sourceIngestedAt: string | null;
}>;

const ATHENA_ITEMS_CANONICAL_TABLE =
  process.env.DUNN_HOT_COLD_ATHENA_ITEMS_CANONICAL_TABLE ??
  "gcp_bronze.plum_items_canonical";
const ATHENA_CHECKS_CANONICAL_TABLE =
  process.env.DUNN_HOT_COLD_ATHENA_CHECKS_CANONICAL_TABLE ??
  "gcp_bronze.plum_checks_canonical";

export const DUNN_HOT_COLD_SOURCE_SELECTION_VERSION =
  "canonical-latest-check-v1";

export function dunnHotColdAthenaSourceTables(): {
  checks: string;
  items: string;
} {
  return {
    checks: ATHENA_CHECKS_CANONICAL_TABLE,
    items: ATHENA_ITEMS_CANONICAL_TABLE,
  };
}

function assertYmd(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${field} must be a valid date`);
  }
}

function sqlString(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function dunnHotColdSourceThroughDate(
  endDate: string,
  now = new Date(),
): string {
  assertYmd(endDate, "endDate");
  const today = now.toISOString().slice(0, 10);
  return today > endDate ? today : endDate;
}

function assertSourcePartitionRange(
  startDate: string,
  endDate: string,
  sourceThroughDate: string,
): void {
  assertYmd(sourceThroughDate, "sourceThroughDate");
  if (sourceThroughDate < endDate || sourceThroughDate < startDate) {
    throw new Error("sourceThroughDate cannot be before the business range");
  }
}

/**
 * Implements the intended latest-check selection directly against the two
 * canonical Iceberg tables. The source-date regexp deliberately uses Trino's
 * single-backslash digit class; the stored Glue view has a double-backslash
 * pattern that matches a literal slash and can fall through to its secondary
 * sort fields. Both tables are identity-partitioned by restaurant and dt.
 * Keeping literal dt predicates inside each table scan guarantees partition
 * pruning; filtering the view did not provide that guarantee and the view does
 * not expose the old yyyymm field.
 *
 * `sourceThroughDate` intentionally extends past the business-date range.
 * Historical checks can be re-exported days or weeks later, and the latest
 * view chooses that newer source file. The lower bound is the first requested
 * business date because a source file cannot predate the transaction it
 * contains.
 */
export function buildDunnLatestSourceCtes(
  startDate: string,
  endDate: string,
  sourceThroughDate: string,
  includeCheckJson = false,
): string {
  assertSourcePartitionRange(startDate, endDate, sourceThroughDate);
  return `
ranked_source_checks AS (
  SELECT
    c.restaurant,
    c.site_id,
    c.busi_date,
    c.check_num,
    c.order_num,
    c.check_status,
    c.source_key AS check_source_key,
    ${includeCheckJson ? "c.check_json," : ""}
    ROW_NUMBER() OVER (
      PARTITION BY
        c.restaurant,
        c.site_id,
        c.busi_date,
        c.check_num,
        COALESCE(c.order_num, '__NULL__')
      ORDER BY
        TRY_CAST(
          REGEXP_EXTRACT(
            c.source_key,
            '.*/(\\d{4}-\\d{2}-\\d{2})/[^/]+$',
            1
          ) AS date
        ) DESC,
        COALESCE(c.closed_at, c.opened_at) DESC,
        c.source_key DESC
    ) AS source_rank
  FROM ${ATHENA_CHECKS_CANONICAL_TABLE} c
  WHERE c.restaurant = 'dunn_brothers'
    AND c.dt BETWEEN ${sqlString(startDate)} AND ${sqlString(sourceThroughDate)}
    AND c.busi_date BETWEEN DATE ${sqlString(startDate)} AND DATE ${sqlString(endDate)}
    AND c.site_id IS NOT NULL
    AND c.busi_date IS NOT NULL
    AND c.check_num IS NOT NULL
),
latest_source_checks AS (
  SELECT
    restaurant,
    site_id,
    busi_date,
    check_num,
    order_num,
    check_status,
    ${includeCheckJson ? "check_json," : ""}
    check_source_key
  FROM ranked_source_checks
  WHERE source_rank = 1
),
latest_source_items AS (
  SELECT
    i.ingested_at,
    i.source_key,
    i.timeslip_id,
    i.site_id,
    i.check_num,
    i.order_num,
    i.check_status,
    i.busi_date,
    i.item_jn,
    i.item_id,
    i.button_name,
    i.qty,
    i.amount,
    i.item_json
  FROM ${ATHENA_ITEMS_CANONICAL_TABLE} i
  INNER JOIN latest_source_checks c
    ON i.restaurant = c.restaurant
   AND i.site_id = c.site_id
   AND i.busi_date = c.busi_date
   AND i.check_num = c.check_num
   AND COALESCE(i.order_num, '__NULL__') = COALESCE(c.order_num, '__NULL__')
   AND i.source_key = c.check_source_key
  WHERE i.restaurant = 'dunn_brothers'
    AND i.dt BETWEEN ${sqlString(startDate)} AND ${sqlString(sourceThroughDate)}
    AND i.busi_date BETWEEN DATE ${sqlString(startDate)} AND DATE ${sqlString(endDate)}
)`.trim();
}

/**
 * A single, partition-pruned extraction for local snapshotting. This query is
 * independent of the classification rules and returns only the fields needed
 * to reconstruct parent/modifier relationships and net sales.
 */
export function buildDunnHotColdRawExtractSql(
  startDate: string,
  endDate: string,
  sourceThroughDate = dunnHotColdSourceThroughDate(endDate),
): string {
  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  if (startDate > endDate) {
    throw new Error("startDate cannot be after endDate");
  }
  assertSourcePartitionRange(startDate, endDate, sourceThroughDate);

  return `
WITH
${buildDunnLatestSourceCtes(startDate, endDate, sourceThroughDate)}
SELECT
  CAST(busi_date AS varchar) AS business_date,
  CAST(
    CASE
      WHEN TRIM(CAST(site_id AS varchar)) = '1601' THEN 160
      WHEN REGEXP_LIKE(LOWER(TRIM(CAST(site_id AS varchar))), '^new[0-9]+$')
        THEN TRY_CAST(REGEXP_EXTRACT(TRIM(CAST(site_id AS varchar)), '([0-9]+)$', 1) AS integer)
      WHEN REGEXP_LIKE(TRIM(CAST(site_id AS varchar)), '^[0-9]+$')
        THEN TRY_CAST(TRIM(CAST(site_id AS varchar)) AS integer)
      ELSE NULL
    END AS varchar
  ) AS store_id_num,
  COALESCE(TRIM(CAST(check_num AS varchar)), '') AS check_num,
  COALESCE(TRIM(CAST(order_num AS varchar)), '') AS order_num,
  COALESCE(TRIM(CAST(timeslip_id AS varchar)), '') AS timeslip_id,
  COALESCE(
    NULLIF(TRIM(CAST(item_jn AS varchar)), ''),
    NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.jn')), '')
  ) AS item_jn,
  NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.pjn')), '') AS parent_jn,
  COALESCE(NULLIF(TRIM(CAST(item_id AS varchar)), ''), '') AS item_id,
  COALESCE(TRIM(CAST(button_name AS varchar)), '') AS item_name,
  CAST(
    COALESCE(
      TRY_CAST(qty AS double),
      TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.qty') AS double),
      TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.quantity') AS double),
      0
    ) AS varchar
  ) AS quantity,
  CAST(
    COALESCE(TRY_CAST(amount AS bigint), 0)
      - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.ticketDiscount') AS bigint), 0)
      - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.itemDiscount') AS bigint), 0)
    AS varchar
  ) AS net_sales_cents,
  CAST(TRY_CAST(ingested_at AS timestamp) AS varchar) AS source_ingested_at
FROM latest_source_items
WHERE check_status = 'Closed'
  AND CAST(busi_date AS date) BETWEEN DATE '${startDate}' AND DATE '${endDate}'
`.trim();
}

function rulesCte(rules: readonly DunnHotColdRule[]): string {
  if (rules.length === 0) {
    return `rules (item_id, button_name_norm, drink_name, rule_classification) AS (
      SELECT CAST(NULL AS varchar), CAST(NULL AS varchar), CAST(NULL AS varchar), CAST(NULL AS varchar)
      WHERE false
    )`;
  }
  const values = rules
    .map((rule) => {
      const drinkName = rule.drinkName ? sqlString(rule.drinkName) : "NULL";
      return `(${sqlString(rule.itemId)}, ${sqlString(rule.buttonName.trim().toLowerCase())}, ${drinkName}, ${sqlString(rule.classification)})`;
    })
    .join(",\n      ");
  return `rules (item_id, button_name_norm, drink_name, rule_classification) AS (
      VALUES
      ${values}
    )`;
}

/**
 * One result row per physical parent item. The key deliberately includes the
 * store, business date, check number, order number, timeslip, and item JN.
 * Order numbers are not globally unique and must never be used alone.
 */
export function buildDunnHotColdClassificationSql(input: {
  startDate: string;
  endDate: string;
  sourceThroughDate?: string;
  rules: readonly DunnHotColdRule[];
}): string {
  const coldModifierNames = DUNN_COLD_MODIFIER_NAMES.map(sqlString).join(", ");
  const hotModifierNames = DUNN_HOT_MODIFIER_NAMES.map(sqlString).join(", ");
  const knownNonBeveragePredicate = DUNN_KNOWN_NON_BEVERAGE_ITEMS.map(
    (item) =>
      `(item_id = ${sqlString(item.itemId)} AND item_name_norm = ${sqlString(item.itemName)})`,
  ).join(" OR ");
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new Error("startDate cannot be after endDate");
  }
  const sourceThroughDate =
    input.sourceThroughDate ?? dunnHotColdSourceThroughDate(input.endDate);
  assertSourcePartitionRange(input.startDate, input.endDate, sourceThroughDate);

  return `
WITH
	    ${buildDunnLatestSourceCtes(input.startDate, input.endDate, sourceThroughDate)},
	    ${rulesCte(input.rules)},
	    normalized_source AS (
	      SELECT
	        CASE
	          WHEN TRIM(CAST(site_id AS varchar)) = '1601' THEN 160
          WHEN REGEXP_LIKE(LOWER(TRIM(CAST(site_id AS varchar))), '^new[0-9]+$')
            THEN TRY_CAST(REGEXP_EXTRACT(TRIM(CAST(site_id AS varchar)), '([0-9]+)$', 1) AS integer)
          WHEN REGEXP_LIKE(TRIM(CAST(site_id AS varchar)), '^[0-9]+$')
            THEN TRY_CAST(TRIM(CAST(site_id AS varchar)) AS integer)
          ELSE NULL
        END AS store_id_num,
	        CAST(busi_date AS date) AS business_date,
	        COALESCE(TRIM(CAST(check_num AS varchar)), '') AS check_num_key,
	        COALESCE(TRIM(CAST(order_num AS varchar)), '') AS order_num_key,
	        COALESCE(TRIM(CAST(timeslip_id AS varchar)), '') AS timeslip_id_key,
	        COALESCE(
	          NULLIF(TRIM(CAST(item_jn AS varchar)), ''),
	          NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.jn')), '')
	        ) AS item_jn,
	        NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.pjn')), '') AS parent_jn,
	        COALESCE(NULLIF(TRIM(CAST(item_id AS varchar)), ''), '') AS item_id,
	        COALESCE(TRIM(CAST(button_name AS varchar)), '') AS item_name,
	        LOWER(TRIM(COALESCE(CAST(button_name AS varchar), ''))) AS item_name_norm,
	        COALESCE(
	          TRY_CAST(qty AS double),
	          TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.qty') AS double),
	          TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.quantity') AS double),
	          0
	        ) AS quantity,
	        COALESCE(TRY_CAST(amount AS bigint), 0)
	          - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.ticketDiscount') AS bigint), 0)
	          - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.itemDiscount') AS bigint), 0)
	          AS net_sales_cents,
	        TRY_CAST(ingested_at AS timestamp) AS source_ingested_at
	      FROM latest_source_items
	      WHERE check_status = 'Closed'
	        AND CAST(busi_date AS date) BETWEEN DATE '${input.startDate}' AND DATE '${input.endDate}'
	    ),
	    ranked_base AS (
	      SELECT
	        store_id_num,
	        business_date,
	        CONCAT(
	          COALESCE(CAST(store_id_num AS varchar), ''), '|',
	          CAST(business_date AS varchar), '|check:',
	          check_num_key, '|order:',
	          order_num_key, '|timeslip:',
	          timeslip_id_key
	        ) AS receipt_key,
	        item_jn,
	        parent_jn,
	        item_id,
	        item_name,
	        item_name_norm,
	        quantity,
	        net_sales_cents,
	        source_ingested_at,
	        DENSE_RANK() OVER (
	          PARTITION BY
	            store_id_num,
	            business_date,
	            check_num_key,
	            order_num_key,
	            timeslip_id_key,
	            item_jn
	          ORDER BY source_ingested_at DESC NULLS LAST
	        ) AS physical_row_rank
	      FROM normalized_source
	    ),
	    latest_base AS (
      SELECT DISTINCT *
      FROM ranked_base
      WHERE physical_row_rank = 1
        AND item_jn IS NOT NULL
    ),
	    base AS (
      SELECT candidate.*
      FROM latest_base candidate
      WHERE NOT (
        candidate.item_jn = '0'
        AND EXISTS (
          SELECT 1
          FROM latest_base real_item
          WHERE real_item.store_id_num = candidate.store_id_num
            AND real_item.business_date = candidate.business_date
            AND real_item.receipt_key = candidate.receipt_key
            AND real_item.item_jn <> '0'
            AND real_item.parent_jn IS NOT DISTINCT FROM candidate.parent_jn
            AND real_item.item_id = candidate.item_id
            AND real_item.item_name = candidate.item_name
            AND real_item.quantity = candidate.quantity
            AND real_item.net_sales_cents = candidate.net_sales_cents
        )
      )
    ),
    parent_items AS (
      SELECT * FROM base
      WHERE parent_jn IS NULL
        AND item_jn IS NOT NULL
        AND store_id_num > 0
        AND NOT (${knownNonBeveragePredicate})
    ),
    modifier_flags AS (
      SELECT
        p.store_id_num,
        p.business_date,
        p.receipt_key,
        p.item_jn,
        MAX(CASE WHEN m.item_name_norm IN (${coldModifierNames}) THEN 1 ELSE 0 END) AS has_iced,
        MAX(CASE WHEN m.item_name_norm IN (${hotModifierNames}) THEN 1 ELSE 0 END) AS has_hot,
        COALESCE(SUM(m.net_sales_cents), 0) AS modifier_net_sales_cents
      FROM parent_items p
      LEFT JOIN base m
        ON m.store_id_num = p.store_id_num
       AND m.business_date = p.business_date
       AND m.receipt_key = p.receipt_key
       AND m.parent_jn = p.item_jn
      GROUP BY p.store_id_num, p.business_date, p.receipt_key, p.item_jn
    ),
    classified AS (
      SELECT
        p.*,
        r.drink_name,
        r.rule_classification,
        f.has_iced,
        f.has_hot,
        f.modifier_net_sales_cents,
        CASE
          WHEN f.has_iced = 1 AND f.has_hot = 1 THEN 'unclassified'
          WHEN f.has_iced = 1 THEN 'cold'
          WHEN f.has_hot = 1 THEN 'hot'
          WHEN r.rule_classification IN ('hot', 'cold') THEN r.rule_classification
          ELSE 'unclassified'
        END AS classification,
        CASE
          WHEN f.has_iced = 1 AND f.has_hot = 1 THEN 'conflicting_modifiers'
          WHEN f.has_iced = 1 THEN 'explicit_cold'
          WHEN f.has_hot = 1 THEN 'explicit_hot'
          WHEN r.rule_classification IN ('hot', 'cold') THEN 'fixed_rule'
          WHEN r.rule_classification = 'variable' THEN 'variable_missing_modifier'
          ELSE 'unmapped'
        END AS classification_method
      FROM parent_items p
      LEFT JOIN modifier_flags f
        ON f.store_id_num = p.store_id_num
       AND f.business_date = p.business_date
       AND f.receipt_key = p.receipt_key
       AND f.item_jn = p.item_jn
      LEFT JOIN rules r
        ON r.item_id = p.item_id
       AND r.button_name_norm = p.item_name_norm
    )
SELECT
  CAST(business_date AS varchar) AS business_date,
  CAST(store_id_num AS varchar) AS store_id_num,
  receipt_key,
  item_jn,
  item_id,
  item_name,
  drink_name,
  classification,
  classification_method,
  CAST(quantity AS varchar) AS quantity,
  CAST(net_sales_cents AS varchar) AS parent_net_sales_cents,
  CAST(modifier_net_sales_cents AS varchar) AS modifier_net_sales_cents,
  CAST(source_ingested_at AS varchar) AS source_ingested_at
FROM classified
WHERE (rule_classification <> 'excluded' OR has_iced = 1 OR has_hot = 1)
   OR rule_classification IS NULL
`.trim();
}

export function buildDunnHotColdReadinessSql(
  startDate: string,
  endDate: string,
  sourceThroughDate = dunnHotColdSourceThroughDate(endDate),
): string {
  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  assertSourcePartitionRange(startDate, endDate, sourceThroughDate);
  return `
	WITH
	${buildDunnLatestSourceCtes(startDate, endDate, sourceThroughDate)},
	normalized_source AS (
	  SELECT
	    CASE
      WHEN TRIM(CAST(site_id AS varchar)) = '1601' THEN 160
      WHEN REGEXP_LIKE(LOWER(TRIM(CAST(site_id AS varchar))), '^new[0-9]+$')
        THEN TRY_CAST(REGEXP_EXTRACT(TRIM(CAST(site_id AS varchar)), '([0-9]+)$', 1) AS integer)
      WHEN REGEXP_LIKE(TRIM(CAST(site_id AS varchar)), '^[0-9]+$')
        THEN TRY_CAST(TRIM(CAST(site_id AS varchar)) AS integer)
      ELSE NULL
	    END AS store_id_num,
	    CAST(busi_date AS date) AS business_date,
    COALESCE(TRIM(CAST(check_num AS varchar)), '') AS check_num_key,
    COALESCE(TRIM(CAST(order_num AS varchar)), '') AS order_num_key,
    COALESCE(TRIM(CAST(timeslip_id AS varchar)), '') AS timeslip_id_key,
    COALESCE(
      NULLIF(TRIM(CAST(item_jn AS varchar)), ''),
      NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.jn')), '')
    ) AS item_jn_key,
    NULLIF(TRIM(JSON_EXTRACT_SCALAR(item_json, '$.pjn')), '') AS parent_jn,
    COALESCE(NULLIF(TRIM(CAST(item_id AS varchar)), ''), '') AS item_id,
    COALESCE(TRIM(CAST(button_name AS varchar)), '') AS item_name,
    COALESCE(
      TRY_CAST(qty AS double),
      TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.qty') AS double),
      TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.quantity') AS double),
      0
    ) AS quantity,
    COALESCE(TRY_CAST(amount AS bigint), 0)
      - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.ticketDiscount') AS bigint), 0)
      - COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(item_json, '$.itemDiscount') AS bigint), 0)
      AS net_sales_cents,
	    TRY_CAST(ingested_at AS timestamp) AS source_ingested_at
	  FROM latest_source_items
	  WHERE check_status = 'Closed'
	    AND CAST(busi_date AS date) BETWEEN DATE '${startDate}' AND DATE '${endDate}'
	),
	ranked_source AS (
	  SELECT
	    *,
	    DENSE_RANK() OVER (
	      PARTITION BY
	        store_id_num,
	        business_date,
	        check_num_key,
	        order_num_key,
	        timeslip_id_key,
	        item_jn_key
	      ORDER BY source_ingested_at DESC NULLS LAST
	    ) AS physical_row_rank
	  FROM normalized_source
	),
	latest_distinct_source AS (
	  SELECT DISTINCT
	    store_id_num, business_date, check_num_key, order_num_key,
	    timeslip_id_key, item_jn_key, parent_jn, item_id, item_name,
    quantity, net_sales_cents
  FROM ranked_source
  WHERE physical_row_rank = 1
),
	usable_latest_source AS (
	  SELECT candidate.*
	  FROM latest_distinct_source candidate
	  WHERE NOT (
	    candidate.item_jn_key = '0'
	    AND EXISTS (
	      SELECT 1
	      FROM latest_distinct_source real_item
	      WHERE real_item.store_id_num = candidate.store_id_num
	        AND real_item.business_date = candidate.business_date
	        AND real_item.check_num_key = candidate.check_num_key
	        AND real_item.order_num_key = candidate.order_num_key
	        AND real_item.timeslip_id_key = candidate.timeslip_id_key
	        AND real_item.item_jn_key <> '0'
	        AND real_item.parent_jn IS NOT DISTINCT FROM candidate.parent_jn
	        AND real_item.item_id = candidate.item_id
	        AND real_item.item_name = candidate.item_name
	        AND real_item.quantity = candidate.quantity
	        AND real_item.net_sales_cents = candidate.net_sales_cents
	    )
	  )
	),
	conflicting_physical_keys AS (
	  SELECT
	    store_id_num, business_date, check_num_key, order_num_key,
	    timeslip_id_key, item_jn_key
  FROM usable_latest_source
  WHERE item_jn_key IS NOT NULL
    AND store_id_num > 0
	  GROUP BY
	    store_id_num, business_date, check_num_key, order_num_key,
	    timeslip_id_key, item_jn_key
  HAVING COUNT(*) > 1
)
SELECT
  CAST(COUNT(DISTINCT CAST(busi_date AS date)) AS varchar) AS source_day_count,
  CAST(COUNT(*) AS varchar) AS source_row_count,
  CAST((SELECT COUNT(*) FROM conflicting_physical_keys) AS varchar)
    AS source_conflicting_physical_key_count,
  CAST(MAX(TRY_CAST(ingested_at AS timestamp)) AS varchar) AS source_max_ingested_at
FROM latest_source_items
WHERE check_status = 'Closed'
  AND CAST(busi_date AS date) BETWEEN DATE '${startDate}' AND DATE '${endDate}'
`.trim();
}

function int(value: string | null | undefined): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function num(value: string | null | undefined): number {
  const parsed = Number(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function fetchDunnHotColdSourceRows(input: {
  startDate: string;
  endDate: string;
  rules: readonly DunnHotColdRule[];
}): Promise<DunnHotColdSourceRow[]> {
  const rows = await runAthenaQuery(buildDunnHotColdClassificationSql(input), {
    cacheTtlSeconds: 0,
    timeoutMs: 10 * 60 * 1000,
  });
  return rows.map((row) => ({
    businessDate: String(row.business_date ?? ""),
    storeIdNum: int(row.store_id_num),
    receiptKey: String(row.receipt_key ?? ""),
    itemJn: String(row.item_jn ?? ""),
    itemId: String(row.item_id ?? ""),
    itemName: String(row.item_name ?? ""),
    drinkName: row.drink_name,
    classification: String(
      row.classification,
    ) as DunnHotColdSourceRow["classification"],
    classificationMethod: String(
      row.classification_method,
    ) as DunnHotColdSourceRow["classificationMethod"],
    quantity: num(row.quantity),
    parentNetSalesCents: int(row.parent_net_sales_cents),
    modifierNetSalesCents: int(row.modifier_net_sales_cents),
    sourceIngestedAt: row.source_ingested_at,
  }));
}

export async function fetchDunnHotColdSourceReadiness(
  startDate: string,
  endDate: string,
): Promise<DunnHotColdSourceReadiness> {
  const [row] = await runAthenaQuery(
    buildDunnHotColdReadinessSql(startDate, endDate),
    { cacheTtlSeconds: 0, timeoutMs: 10 * 60 * 1000 },
  );
  return {
    sourceDayCount: int(row?.source_day_count),
    sourceRowCount: int(row?.source_row_count),
    sourceConflictingPhysicalKeyCount: int(
      row?.source_conflicting_physical_key_count,
    ),
    sourceMaxIngestedAt: row?.source_max_ingested_at ?? null,
  };
}
