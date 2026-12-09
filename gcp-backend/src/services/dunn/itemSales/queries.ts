import type { XformityRegistry } from "./xformityRegistry";
import { mappedComponents, type MappedComponent } from "./mappedSelections";
import {
  buildDunnLatestSourceCtes,
  dunnHotColdAthenaSourceTables,
} from "../hotCold/sourceQuery.service";
import type { ItemSelection } from "./types";
import {
  assertDate,
  ItemSalesInputError,
  validateItems,
  validateStores,
} from "./validation";

function boundedSql(sql: string): string {
  if (Buffer.byteLength(sql, "utf8") > 240_000)
    throw new ItemSalesInputError(
      "Too many item names for one export. Choose fewer items or aliases.",
    );
  return sql;
}

function text(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
function storeId(alias: string): string {
  return `CASE WHEN TRIM(CAST(${alias}.site_id AS varchar)) = '1601' THEN 160
    WHEN REGEXP_LIKE(LOWER(TRIM(CAST(${alias}.site_id AS varchar))), '^new[0-9]+$')
      THEN TRY_CAST(REGEXP_EXTRACT(TRIM(CAST(${alias}.site_id AS varchar)), '([0-9]+)$', 1) AS integer)
    ELSE TRY_CAST(TRIM(CAST(${alias}.site_id AS varchar)) AS integer) END`;
}
// Guest bills list journal numbers for root items. Modifiers inherit the bill
// of their nearest listed ancestor, which can be several levels above them.
const billScopeCtes = `bill_documents AS (
 SELECT c.*,
 TRY_CAST(JSON_EXTRACT(check_json,'$.items') AS ARRAY(ROW(jn varchar,pjn varchar))) AS item_links,
 TRY_CAST(JSON_EXTRACT(check_json,'$.billDetails') AS ARRAY(json)) AS bill_details,
 TRY_CAST(JSON_EXTRACT(check_json,'$.payments') AS ARRAY(json)) AS tenders
 FROM scoped_receipts c
), bill_lists AS (
 SELECT c.*,TRY(MAP_FROM_ENTRIES(TRANSFORM(item_links,i -> ROW(i.jn,i.pjn)))) AS journal_parents,
 TRANSFORM(bill_details,b -> CAST(ROW(
   JSON_EXTRACT_SCALAR(b,'$.cn'),
   TRY_CAST(JSON_EXTRACT_SCALAR(b,'$.isOpen') AS boolean),
   TRY_CAST(JSON_EXTRACT_SCALAR(b,'$.isClosed') AS boolean),
   TRY_CAST(JSON_EXTRACT_SCALAR(b,'$.balance') AS bigint),
   TRY_CAST(JSON_EXTRACT_SCALAR(b,'$.total') AS bigint),
   TRANSFORM(MAP_VALUES(TRY_CAST(COALESCE(
     TRY(JSON_PARSE(JSON_EXTRACT_SCALAR(b,'$.guests'))), JSON_EXTRACT(b,'$.guests'))
     AS MAP(varchar,json))),g -> TRY_CAST(JSON_EXTRACT(g,'$.items') AS ARRAY(varchar)))
 ) AS ROW(cn varchar,is_open boolean,is_closed boolean,balance bigint,total bigint,guest_items ARRAY(ARRAY(varchar)))))
 AS parsed_bills FROM bill_documents c
), bill_states AS (
 SELECT c.*,
 -- A terminal cancellation does not establish that PMix excluded an open check.
 -- Require an active pending attempt with no captured funds, or distinguish an
 -- entirely unpaid bill from a separately settled bill on the same receipt.
 CARDINALITY(parsed_bills)>1 AND ANY_MATCH(parsed_bills,b ->
   b.is_closed AND NOT b.is_open AND b.balance=0 AND b.total>0) AS has_settled_sibling,
 IF(CARDINALITY(parsed_bills)>0 AND journal_parents IS NOT NULL AND
   ANY_MATCH(parsed_bills,b -> ANY_MATCH(b.guest_items,g -> CARDINALITY(g)>0)) AND
   ALL_MATCH(parsed_bills,b -> b.is_open IS NOT NULL AND b.is_closed IS NOT NULL
     AND b.is_open<>b.is_closed AND b.balance IS NOT NULL AND b.total IS NOT NULL
     AND CARDINALITY(b.guest_items)>0 AND
     ALL_MATCH(b.guest_items,g -> g IS NOT NULL AND
       ALL_MATCH(g,j -> j IS NOT NULL AND CONTAINS(MAP_KEYS(journal_parents),j)))),
   1,0) AS bill_scope_known
 FROM bill_lists c
), classified_bills AS (
 SELECT c.*,TRANSFORM(parsed_bills,b -> CAST(ROW(
   CASE WHEN b.is_open AND b.total>0 AND b.balance=b.total AND (
     has_settled_sibling
     OR (ANY_MATCH(tenders,t -> (CARDINALITY(parsed_bills)=1 OR JSON_EXTRACT_SCALAR(t,'$.cn')=b.cn)
                               AND LOWER(JSON_EXTRACT_SCALAR(t,'$.status'))='processing')
         AND ALL_MATCH(tenders,t -> (CARDINALITY(parsed_bills)>1 AND JSON_EXTRACT_SCALAR(t,'$.cn')<>b.cn)
                                OR (TRY_CAST(JSON_EXTRACT_SCALAR(t,'$.total') AS bigint)=0
                                    AND TRY_CAST(JSON_EXTRACT_SCALAR(t,'$.applied') AS bigint)=0))))
     THEN 'unpaid'
        WHEN b.is_open AND b.balance>0 AND b.balance<b.total THEN 'partial'
        ELSE 'included' END,
   FLATTEN(b.guest_items)) AS ROW(state varchar,journals ARRAY(varchar)))) AS bill_journals
 FROM bill_states c
), scoped_checks AS (
 SELECT c.*,
 ARRAY_DISTINCT(FLATTEN(TRANSFORM(bill_journals,b -> b.journals))) AS referenced_journals,
 ARRAY_DISTINCT(FLATTEN(TRANSFORM(FILTER(bill_journals,b -> b.state<>'unpaid'),b -> b.journals))) AS included_journals,
 ARRAY_DISTINCT(FLATTEN(TRANSFORM(FILTER(bill_journals,b -> b.state<>'included'),b -> b.journals))) AS unsettled_journals
 FROM classified_bills c
)`;

function source(
  input: {
    startDate: string;
    endDate: string;
    sourceThroughDate: string;
    storeIds: number[] | "all";
  },
  receiptScope: "closed" | "all" = "closed",
): string {
  assertDate(input.startDate, "startDate");
  assertDate(input.endDate, "endDate");
  assertDate(input.sourceThroughDate, "sourceThroughDate");
  const stores =
    input.storeIds === "all" ? null : validateStores(input.storeIds).join(",");
  const statusFilter =
    receiptScope === "closed"
      ? " AND LOWER(TRIM(c.check_status)) = 'closed'"
      : "";
  const includeBill = receiptScope === "all";
  return `${buildDunnLatestSourceCtes(input.startDate, input.endDate, input.sourceThroughDate, includeBill)},
${includeBill ? "scoped_receipts" : "scoped_checks"} AS (
 SELECT c.*, ${storeId("c")} AS store_id_num
 FROM latest_source_checks c
 WHERE ${stores ? `(${storeId("c")}) IN (${stores})` : "true"}${statusFilter}
),${includeBill ? `\n${billScopeCtes},` : ""}
scoped_items AS (
 SELECT i.*, c.store_id_num${
   includeBill
     ? `, c.bill_scope_known,c.journal_parents,
 c.referenced_journals,c.included_journals,c.unsettled_journals`
     : ""
 }
 FROM latest_source_items i JOIN scoped_checks c
 ON i.site_id=c.site_id AND i.busi_date=c.busi_date AND i.check_num=c.check_num
 AND COALESCE(i.order_num,'__NULL__')=COALESCE(c.order_num,'__NULL__')
 AND i.source_key=c.check_source_key
 ${stores ? `WHERE (${storeId("i")}) IN (${stores})` : ""}
)`;
}

/** All receipt identities and sites in the same chain-wide day as the PMix report. */
export function buildMappingReceiptIdentitiesSql(
  date: string,
  through: string,
): string {
  return boundedSql(`WITH ${buildDunnLatestSourceCtes(date, date, through)}
    SELECT DISTINCT trim(cast(item_id AS varchar)) AS item_id, button_name, CAST(NULL AS varchar) AS site
    FROM latest_source_items
    WHERE regexp_like(trim(cast(item_id AS varchar)), '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
      AND length(button_name) BETWEEN 1 AND 300 AND trim(button_name) <> ''
    UNION ALL
    SELECT DISTINCT NULL,NULL,coalesce(cast(${storeId("c")} AS varchar),'unknown') FROM latest_source_checks c
    ORDER BY 1,2,3`);
}

export function buildItemSalesCatalogSql(input: {
  startDate: string;
  endDate: string;
  sourceThroughDate: string;
  storeIds: number[];
  search?: string;
  ids?: string[];
}): string {
  const terms: string[] = [];
  if (input.search)
    terms.push(
      `STRPOS(LOWER(COALESCE(button_name,'')),${text(input.search.toLowerCase())})>0 OR STRPOS(LOWER(CAST(item_id AS varchar)),${text(input.search.toLowerCase())})>0`,
    );
  if (input.ids?.length)
    terms.push(
      `CAST(item_id AS varchar) IN (${input.ids.map(text).join(",")})`,
    );
  return boundedSql(`WITH ${source(input)}
 SELECT TRIM(CAST(item_id AS varchar)) AS item_id, button_name AS item_name,
 CAST(MIN(busi_date) AS varchar) AS first_seen, CAST(MAX(busi_date) AS varchar) AS last_seen,
 CAST(COUNT(DISTINCT store_id_num) AS varchar) AS store_count
 FROM scoped_items
 WHERE NULLIF(TRIM(CAST(item_id AS varchar)),'') IS NOT NULL AND NULLIF(TRIM(button_name),'') IS NOT NULL
 ${terms.length ? `AND (${terms.map((term) => `(${term})`).join(" OR ")})` : ""}
 GROUP BY 1,2 ORDER BY MAX(busi_date) DESC,2,1 LIMIT 201`);
}

/** Offline snapshot only: retain each store's exact identities; never truncate. */
export function buildItemSalesCatalogSnapshotSql(input: {
  startDate: string;
  endDate: string;
  sourceThroughDate: string;
  storeIds: number[];
}): string {
  return boundedSql(`WITH ${source(input)}
 SELECT store_id_num AS store_id, TRIM(CAST(item_id AS varchar)) AS item_id,
 button_name AS item_name, CAST(MIN(busi_date) AS varchar) AS first_seen,
 CAST(MAX(busi_date) AS varchar) AS last_seen
 FROM scoped_items
 WHERE NULLIF(TRIM(CAST(item_id AS varchar)),'') IS NOT NULL
 AND NULLIF(TRIM(button_name),'') IS NOT NULL
 GROUP BY 1,2,3 ORDER BY 1,2,3`);
}

// xFormity reports the store-day sum of fractional dispenser portions rounded
// once. Receipt discounts, refunds and bill membership still come from the
// same adjusted item lines as the rest of the export.
function shotPortionCtes(
  input: { startDate: string; endDate: string; storeIds: number[] },
  shots: MappedComponent[],
) {
  const shotPairs = shots.flatMap((s) =>
    s.names.map(
      (n) => `(${s.index},${text(s.itemId)},${text(n!)},${s.weight})`,
    ),
  );
  // This is the canonical receipt source used to calibrate portionQuantity.
  const site = `CASE WHEN TRIM(CAST(store_id AS varchar))='1601' THEN 160
    ELSE TRY_CAST(REGEXP_REPLACE(LOWER(TRIM(CAST(store_id AS varchar))),'^new','') AS integer) END`;
  return `shot_buttons(selection_index,item_id,item_name,unit_weight) AS (VALUES ${shotPairs.join(",")}),
 portion_receipts AS (
 SELECT ${site} AS store_id_num,busi_date,
 TRY_CAST(JSON_EXTRACT(raw_json,'$.items') AS ARRAY(json)) AS lines,
 TRY_CAST(JSON_EXTRACT(raw_json,'$.voids') AS ARRAY(json)) AS voids
 FROM gcp_silver.dunn_checks_canonical_v1
 WHERE busi_date BETWEEN DATE ${text(input.startDate)} AND DATE ${text(input.endDate)}
 AND ${site} IN (${input.storeIds.join(",")})
 AND LOWER(COALESCE(check_status,'')) NOT IN ('void','voided','deleted','canceled','cancelled')
 AND LOWER(COALESCE(JSON_EXTRACT_SCALAR(raw_json,'$.isRefund'),'false'))<>'true'
 ), portion_adjustments AS (
 SELECT r.store_id_num,r.busi_date,s.selection_index,
 ROUND(SUM(COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(line,'$.portionQuantity') AS decimal(18,6)),0)
           *TRY_CAST(JSON_EXTRACT_SCALAR(line,'$.qty') AS decimal(18,6))))-
 SUM(s.unit_weight *TRY_CAST(JSON_EXTRACT_SCALAR(line,'$.qty') AS decimal(18,6))) AS quantity_delta,
 MAX(IF(COALESCE(ANY_MATCH(r.voids,v->JSON_EXTRACT_SCALAR(v,'$.itemID')=s.item_id),false),1,0)) AS portion_unresolved
 FROM portion_receipts r CROSS JOIN UNNEST(r.lines) AS lines(line)
 JOIN shot_buttons s ON s.item_id=JSON_EXTRACT_SCALAR(line,'$.itemID')
 AND s.item_name=JSON_EXTRACT_SCALAR(line,'$.buttonName')
 GROUP BY 1,2,3
 ), displayed_totals AS (
 SELECT COALESCE(t.store_id_num,p.store_id_num) AS store_id_num,COALESCE(t.busi_date,p.busi_date) AS busi_date,
 COALESCE(t.selection_index,p.selection_index) AS selection_index,COALESCE(t.quantity,0)+COALESCE(p.quantity_delta,0) AS quantity,
 COALESCE(t.net_sales_cents,0) AS net_sales_cents,COALESCE(t.adjustment_unresolved,0) AS adjustment_unresolved,
 COALESCE(t.quantity_review_checks,0) AS quantity_review_checks,COALESCE(t.net_review_checks,0) AS net_review_checks,
 COALESCE(p.portion_unresolved,0) AS portion_unresolved
 FROM totals t FULL JOIN portion_adjustments p ON p.store_id_num=t.store_id_num
 AND p.busi_date=t.busi_date AND p.selection_index=t.selection_index
 )`;
}

/** Select latest whole checks first, deduplicate physical lines, then aggregate selections.
 * Check-level adjustments are detected, not arbitrarily assigned to products.
 */
type ExportSqlInput = {
  startDate: string;
  endDate: string;
  sourceThroughDate: string;
  storeIds: number[];
  items: ItemSelection[];
};

export function buildItemSalesExportSql(
  input: ExportSqlInput,
  rules?: XformityRegistry,
): string {
  return buildItemTotalsSql(input, rules, false);
}

// Aggregate all exact receipt identities in one chain-wide scan. The review
// uses the same check selection, voids, bill membership and discounts as export.
export function buildMappingDayEvidenceSql(
  date: string,
  through: string,
): string {
  return buildItemTotalsSql(
    {
      startDate: date,
      endDate: date,
      sourceThroughDate: through,
      storeIds: [],
      items: [],
    },
    undefined,
    true,
  );
}

function buildItemTotalsSql(
  input: ExportSqlInput,
  rules: XformityRegistry | undefined,
  reviewDay: boolean,
): string {
  const items = reviewDay ? [] : validateItems(input.items, rules);
  const pairs = items.flatMap((item, index) =>
    item.buttonNames.map(
      (name) => `(${index},${text(item.itemId)},${text(name)})`,
    ),
  );
  const rawSelection = pairs.length
    ? `VALUES ${pairs.join(",")}`
    : `SELECT CAST(NULL AS integer),CAST(NULL AS varchar),CAST(NULL AS varchar) WHERE false`;
  const includeCroissantDefaults = items.some(
    (item) => item.itemId === "4128" && item.buttonNames.includes("Croissant"),
  );
  // Plum can encode tacitItems as a JSON string containing an array.
  const croissantFlag = includeCroissantDefaults
    ? `COALESCE(CONTAINS(COALESCE(
   TRY(CAST(JSON_PARSE(JSON_EXTRACT_SCALAR(i.item_json,'$.tacitItems')) AS ARRAY(varchar))),
   TRY_CAST(JSON_EXTRACT(i.item_json,'$.tacitItems') AS ARRAY(varchar))), '4128'),false) AS includes_croissant,`
    : "";
  // Explicit bread choices and removals anywhere on the check take precedence.
  // Expand only the selection input, after physical receipt lines have been deduplicated.
  const rawSelectionSource = includeCroissantDefaults
    ? `(SELECT l.*,COUNT_IF(l.item_id='4128') OVER (
     PARTITION BY store_id_num,busi_date,check_key,order_key) AS explicit_croissant_lines
   FROM checked_lines l) l
 CROSS JOIN UNNEST(IF(l.includes_croissant AND l.explicit_croissant_lines=0,
   ARRAY[false,true],ARRAY[false])) AS bread(is_default)
 JOIN selected_items s ON s.item_id=IF(bread.is_default,'4128',l.item_id)
 AND s.item_name=IF(bread.is_default,'Croissant',l.item_name)`
    : "checked_lines l JOIN selected_items s ON l.item_id=s.item_id AND l.item_name=s.item_name";
  const isMapped = items.some((item) => item.itemId.startsWith("xf:"));
  const components = isMapped ? mappedComponents(items, rules) : [];
  const defaults = [
    ...new Set(components.filter((c) => c.implicit).map((c) => c.itemId)),
  ];
  const shots = components.filter((c) => c.shot);
  const parentIds = [...new Set(components.flatMap((c) => c.parentIds))];
  const componentRows = components.flatMap((c) =>
    c.names.map(
      (n) =>
        `(${c.index},${c.component},${text(c.itemId)},${n === null ? "CAST(NULL AS varchar)" : text(n)},${c.implicit},${c.weight}${parentIds.length ? "," + (c.parentIds.length ? `ARRAY[${c.parentIds.map(text).join(",")}]` : "CAST(NULL AS ARRAY(varchar))") : ""})`,
    ),
  );
  const selection = !isMapped
    ? `selected_items(selection_index,item_id,item_name) AS (${rawSelection})`
    : `selected_items(selection_index,component,item_id,item_name,implicit,weight${parentIds.length ? ",parent_ids" : ""}) AS (${
        componentRows.length
          ? "VALUES " + componentRows.join(",")
          : "SELECT 0,0,CAST(NULL AS varchar),CAST(NULL AS varchar),false,1 WHERE false"
      })`;
  const defaultFlag = defaults.length
    ? `COALESCE(
     TRY(CAST(JSON_PARSE(JSON_EXTRACT_SCALAR(i.item_json,'$.tacitItems')) AS ARRAY(varchar))),
     TRY_CAST(JSON_EXTRACT(i.item_json,'$.tacitItems') AS ARRAY(varchar)),CAST(ARRAY[] AS ARRAY(varchar))) AS default_ids,`
    : "";
  // Parent journal numbers are local to a receipt and timeslip. Group before
  // evaluating the product selector to keep unselected package parents visible.
  const receiptFields: string[] = [];
  if (defaults.length)
    receiptFields.push(`ARRAY_DISTINCT(ARRAY_AGG(item_id) OVER (
      PARTITION BY store_id_num,busi_date,check_key,order_key)) AS explicit_ids`);
  if (parentIds.length)
    receiptFields.push(`ARRAY_AGG(IF(item_id IN (${parentIds.map(text).join(",")}),
      ARRAY[item_jn,item_id],NULL)) OVER (
      PARTITION BY store_id_num,busi_date,check_key,order_key,timeslip_key) AS package_parents`);
  const mappedLines = receiptFields.length
    ? `(SELECT l.*,${receiptFields.join(",")} FROM checked_lines l) l`
    : "checked_lines l";
  const parentScope = parentIds.length
    ? ` AND (s.parent_ids IS NULL OR ANY_MATCH(l.package_parents,
      p -> p[1]=l.parent_jn AND CONTAINS(s.parent_ids,p[2])))`
    : "";
  const mappedSource =
    (defaults.length
      ? `${mappedLines}
    CROSS JOIN UNNEST(CONCAT(ARRAY[CAST(NULL AS varchar)],
      ARRAY_INTERSECT(ARRAY_EXCEPT(l.default_ids,l.explicit_ids),ARRAY[${defaults.map(text).join(",")}]))) AS def(default_id)
    JOIN selected_items s ON s.item_id=COALESCE(def.default_id,l.item_id)
      AND s.implicit=(def.default_id IS NOT NULL) AND (s.item_name IS NULL OR s.item_name=l.item_name)`
      : `${mappedLines} JOIN selected_items s ON s.item_id=l.item_id AND (s.item_name IS NULL OR s.item_name=l.item_name)`) +
    parentScope;
  const checkTable = dunnHotColdAthenaSourceTables().checks;
  // Coverage includes open checks. Bill membership and tender evidence decide
  // which lines to count on the latest revision of each receipt.
  // A zero-total receipt is not necessarily voided: free items and discounts
  // remain valid. The full-void rule below requires matching evidence from
  // every retained line, including products outside the user's selection.
  return boundedSql(`WITH ${source(reviewDay ? { ...input, storeIds: "all" } : input, "all")},
 ${reviewDay ? "" : selection + ","}
 check_documents AS (
 SELECT c.store_id_num,c.busi_date,c.check_num,COALESCE(c.order_num,'__NULL__') AS order_key,
 MIN(c.bill_scope_known) AS bill_scope_known,
 MIN(TRY_CAST(d.net_sales AS bigint)) AS final_net_cents,
 MIN(TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.subtotal') AS bigint)) AS final_subtotal_cents,
 MIN(IF(CARDINALITY(c.parsed_bills)=1 AND ELEMENT_AT(c.parsed_bills,1).is_closed
   AND NOT ELEMENT_AT(c.parsed_bills,1).is_open AND ELEMENT_AT(c.parsed_bills,1).balance=0
   AND ELEMENT_AT(c.parsed_bills,1).total>0
   AND TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.billDetails[0].subtotal') AS bigint)
       =TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.subtotal') AS bigint)
   AND TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.billDetails[0].discountTotal') AS bigint)
       =TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.subtotal') AS bigint)-TRY_CAST(d.net_sales AS bigint),1,0)) AS settled_discounted_bill,
 MIN(IF(LOWER(TRIM(c.check_status))='closed',1,0)) AS is_closed,
 MAX(CASE WHEN LOWER(TRIM(COALESCE(c.check_status,''))) IN ('cancelled','canceled','void','voided','deleted')
 THEN 1 ELSE 0 END) AS is_cancelled,
 MAX(CASE WHEN COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.isRefund') AS boolean),false)
 OR LOWER(TRIM(COALESCE(JSON_EXTRACT_SCALAR(d.check_json,'$.orderType'),'')))='refund' THEN 1 ELSE 0 END) AS is_refund,
 MAX(CASE WHEN COALESCE(TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(d.check_json,'$.comps'))),0)>0
 OR (JSON_EXTRACT(d.check_json,'$.comps') IS NOT NULL AND TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(d.check_json,'$.comps'))) IS NULL) THEN 1 ELSE 0 END) AS comp_unresolved,
 MAX(CASE WHEN JSON_EXTRACT(d.check_json,'$.voids') IS NOT NULL AND TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(d.check_json,'$.voids'))) IS NULL THEN 1 ELSE 0 END) AS voids_unparsed,
 MAX(JSON_FORMAT(JSON_EXTRACT(d.check_json,'$.voids'))) AS voids_json,
 MIN(CASE WHEN TRY_CAST(d.net_sales AS bigint)=0 AND TRY_CAST(d.gross_amount AS bigint)=0
 AND TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.total') AS bigint)=0
 AND TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.totalAmount') AS bigint)=0
 AND TRY_CAST(JSON_EXTRACT_SCALAR(d.check_json,'$.discount') AS bigint)=0
 THEN 1 ELSE 0 END) AS zero_total,
 MIN(CASE WHEN JSON_EXTRACT(d.check_json,'$.discounts') IS NULL OR TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(d.check_json,'$.discounts')))=0
 THEN 1 ELSE 0 END) AS empty_discount_history,
 MIN(CASE WHEN LOWER(TRIM(c.check_status))='closed' AND (JSON_EXTRACT(d.check_json,'$.discounts') IS NULL OR
 ALL_MATCH(TRY_CAST(JSON_EXTRACT(d.check_json,'$.discounts') AS ARRAY(JSON)),
 entry -> COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(entry,'$.amount') AS bigint)=0,false)))
 THEN 1 ELSE 0 END) AS closed_without_applied_discount,
 MIN(CASE WHEN TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(d.check_json,'$.items')))=0
 AND TRY_CAST(d.net_sales AS bigint)=0 AND TRY_CAST(d.gross_amount AS bigint)=0 THEN 1 ELSE 0 END) AS confirmed_empty,
 COUNT(DISTINCT CAST(d.check_json AS varchar)) AS document_versions
 FROM scoped_checks c JOIN ${checkTable} d ON d.restaurant=c.restaurant AND d.site_id=c.site_id
 AND d.busi_date=c.busi_date AND d.check_num=c.check_num AND COALESCE(d.order_num,'__NULL__')=COALESCE(c.order_num,'__NULL__')
 AND d.source_key=c.check_source_key
 WHERE d.restaurant='dunn_brothers'
 AND d.dt BETWEEN ${text(input.startDate)} AND ${text(input.sourceThroughDate)}
 AND d.busi_date BETWEEN DATE ${text(input.startDate)} AND DATE ${text(input.endDate)}
 ${reviewDay ? "" : `AND (${storeId("d")}) IN (${validateStores(input.storeIds).join(",")})`}
 GROUP BY 1,2,3,4
 ),
 normalized AS (
 SELECT i.store_id_num,i.busi_date,COALESCE(CAST(i.check_num AS varchar),'') AS check_key,
 COALESCE(CAST(i.order_num AS varchar),'__NULL__') AS order_key,COALESCE(CAST(i.timeslip_id AS varchar),'') AS timeslip_key,
 COALESCE(NULLIF(TRIM(CAST(i.item_jn AS varchar)),''),NULLIF(JSON_EXTRACT_SCALAR(i.item_json,'$.jn'),'')) AS item_jn,
 NULLIF(JSON_EXTRACT_SCALAR(i.item_json,'$.pjn'),'') AS parent_jn,
 TRIM(CAST(i.item_id AS varchar)) AS item_id,COALESCE(i.button_name,'') AS item_name,
 ${isMapped ? defaultFlag : croissantFlag}
 COALESCE(TRY_CAST(i.qty AS double),TRY_CAST(JSON_EXTRACT_SCALAR(i.item_json,'$.qty') AS double),TRY_CAST(JSON_EXTRACT_SCALAR(i.item_json,'$.quantity') AS double)) AS quantity,
 TRY_CAST(i.amount AS bigint) AS gross_sales_cents,
 TRY_CAST(i.amount AS bigint)-COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(i.item_json,'$.ticketDiscount') AS bigint),0)
 -COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(i.item_json,'$.itemDiscount') AS bigint),0) AS net_sales_cents,
 TRY_CAST(i.ingested_at AS timestamp) AS source_ingested_at,
 i.bill_scope_known,i.journal_parents,i.referenced_journals,i.included_journals,i.unsettled_journals
 FROM scoped_items i
 ),
 journal_lines AS (
 SELECT n.*,
 CASE WHEN bill_scope_known=1 AND CARDINALITY(referenced_journals)>0 AND
     CONTAINS(MAP_KEYS(journal_parents),item_jn) THEN
   CASE WHEN parent_jn IS NULL OR CONTAINS(referenced_journals,item_jn) THEN item_jn
        WHEN CONTAINS(referenced_journals,parent_jn) THEN parent_jn
        ELSE REDUCE(MAP_KEYS(journal_parents),item_jn,
          (j,step) -> IF(CONTAINS(referenced_journals,j),j,COALESCE(ELEMENT_AT(journal_parents,j),j)),
          j -> j) END
 END AS bill_journal
 FROM normalized n
 ), bill_lines AS (
 SELECT store_id_num,busi_date,check_key,order_key,timeslip_key,item_jn,parent_jn,item_id,item_name,
 ${isMapped ? (defaults.length ? "default_ids," : "") : includeCroissantDefaults ? "includes_croissant," : ""}
 quantity,gross_sales_cents,net_sales_cents,source_ingested_at,
 CASE WHEN bill_journal IS NULL THEN true
      WHEN CONTAINS(referenced_journals,bill_journal) THEN CONTAINS(included_journals,bill_journal)
      -- A present root omitted by all guests is an obsolete item. Missing
      -- parent links or cycles are insufficient evidence to discard a line.
      ELSE NOT (CONTAINS(MAP_KEYS(journal_parents),bill_journal) AND
                ELEMENT_AT(journal_parents,bill_journal) IS NULL) END AS bill_eligible,
 IF(CONTAINS(unsettled_journals,bill_journal),1,0) AS bill_payment_unresolved
 FROM journal_lines
 ), ranked_lines AS (
 SELECT n.*,DENSE_RANK() OVER(PARTITION BY store_id_num,busi_date,check_key,order_key,timeslip_key,item_jn
 ORDER BY source_ingested_at DESC NULLS LAST) AS physical_rank FROM bill_lines n
 ),
 latest_lines AS (SELECT DISTINCT * FROM ranked_lines WHERE physical_rank=1 AND item_jn IS NOT NULL),
 deduped_lines AS (
 SELECT candidate.* FROM latest_lines candidate WHERE NOT(candidate.item_jn='0' AND EXISTS(
 SELECT 1 FROM latest_lines real_item WHERE real_item.store_id_num=candidate.store_id_num AND real_item.busi_date=candidate.busi_date
 AND real_item.check_key=candidate.check_key AND real_item.order_key=candidate.order_key AND real_item.timeslip_key=candidate.timeslip_key
 AND real_item.item_jn<>'0' AND real_item.parent_jn IS NOT DISTINCT FROM candidate.parent_jn
 AND real_item.item_id=candidate.item_id AND real_item.item_name=candidate.item_name
 AND real_item.quantity IS NOT DISTINCT FROM candidate.quantity AND real_item.net_sales_cents IS NOT DISTINCT FROM candidate.net_sales_cents))
 ),
 raw_checked_lines AS (
 SELECT l.*,COUNT(*) OVER(PARTITION BY store_id_num,busi_date,check_key,order_key,timeslip_key,item_jn) AS physical_versions
 FROM deduped_lines l
 ),
 checked_lines AS (SELECT * FROM raw_checked_lines WHERE bill_eligible),
 item_check_keys AS (
 SELECT DISTINCT store_id_num,busi_date,check_key,order_key FROM raw_checked_lines
 ),
 source_checks AS (
 SELECT c.store_id_num,c.busi_date,COUNT(*) AS check_count,
 SUM(CASE WHEN k.check_key IS NOT NULL OR c.confirmed_empty=1 OR c.is_cancelled=1 THEN 1 ELSE 0 END) AS checks_accounted_for,
 MAX(CASE WHEN c.document_versions<>1 THEN 1 ELSE 0 END) AS check_conflict
 FROM check_documents c LEFT JOIN item_check_keys k ON k.store_id_num=c.store_id_num AND k.busi_date=c.busi_date
 AND k.check_key=c.check_num AND k.order_key=c.order_key GROUP BY 1,2
 ),
 item_checks AS (
 SELECT store_id_num,busi_date,COUNT(DISTINCT ROW(check_key,order_key)) AS item_check_count,
 MAX(CASE WHEN physical_versions>1 OR quantity IS NULL OR net_sales_cents IS NULL THEN 1 ELSE 0 END) AS line_conflict
 FROM raw_checked_lines GROUP BY 1,2
 ),
 unkeyed_lines AS (
 SELECT store_id_num,busi_date,COUNT(*) AS unkeyed_count FROM normalized WHERE item_jn IS NULL GROUP BY 1,2
 ),
 void_entries AS (
 SELECT c.store_id_num,c.busi_date,c.check_num,c.order_key,
 NULLIF(TRIM(JSON_EXTRACT_SCALAR(v,'$.itemID')),'') AS item_id,
 COALESCE(TRY_CAST(JSON_EXTRACT_SCALAR(v,'$.qty') AS double),TRY_CAST(JSON_EXTRACT_SCALAR(v,'$.quantity') AS double)) AS void_quantity,
 TRY_CAST(JSON_EXTRACT_SCALAR(v,'$.amount') AS bigint) AS void_cents
 FROM check_documents c CROSS JOIN UNNEST(COALESCE(TRY_CAST(JSON_PARSE(c.voids_json) AS ARRAY(JSON)),CAST(ARRAY[] AS ARRAY(JSON)))) AS t(v)
 ),
 void_check_status AS (
 SELECT store_id_num,busi_date,check_num,order_key,MAX(CASE WHEN item_id IS NULL THEN 1 ELSE 0 END) AS unknown_item_void,
 MAX(IF(item_id IS NULL AND (void_cents IS NULL OR void_cents<>0),1,0)) AS unknown_item_monetary_void,
 SUM(void_cents) AS void_cents,
 MAX(CASE WHEN void_quantity IS NULL OR NOT IS_FINITE(void_quantity) OR void_quantity<0 OR void_cents IS NULL OR void_cents<0 THEN 1 ELSE 0 END) AS invalid_void
 FROM void_entries GROUP BY 1,2,3,4
 ),
 void_by_item AS (
 SELECT store_id_num,busi_date,check_num,order_key,item_id,SUM(void_quantity) AS void_quantity,SUM(void_cents) AS void_cents,
 MAX(IF(void_quantity IS NULL OR NOT IS_FINITE(void_quantity) OR void_quantity<0,1,0)) AS invalid_void_quantity,
 MAX(IF(void_cents IS NULL OR void_cents<0,1,0)) AS invalid_void_amount,
 MAX(CASE WHEN void_quantity IS NULL OR NOT IS_FINITE(void_quantity) OR void_quantity<0 OR void_cents IS NULL OR void_cents<0 THEN 1 ELSE 0 END) AS invalid_void
 FROM void_entries WHERE item_id IS NOT NULL GROUP BY 1,2,3,4,5
 ),
 item_names_per_check AS (
 SELECT store_id_num,busi_date,check_key,order_key,item_id,COUNT(DISTINCT item_name) AS name_count,
 SUM(quantity) AS quantity,SUM(gross_sales_cents) AS gross_sales_cents,SUM(net_sales_cents) AS net_sales_cents,
 SUM(IF(net_sales_cents<gross_sales_cents,gross_sales_cents,0)) AS discounted_gross,
 SUM(IF(net_sales_cents<gross_sales_cents,net_sales_cents,0)) AS discounted_net,
 SUM(IF(net_sales_cents=gross_sales_cents AND gross_sales_cents>0,quantity,0)) AS undiscounted_charge_quantity,
 MIN(CASE WHEN physical_versions=1 AND IS_FINITE(quantity) AND quantity>=0
 AND net_sales_cents BETWEEN 0 AND gross_sales_cents THEN 1 ELSE 0 END) AS valid_charge
 FROM checked_lines GROUP BY 1,2,3,4,5
 ),
 full_void_checks AS (
 SELECT c.store_id_num,c.busi_date,c.check_num,c.order_key,
 GREATEST(
 -- Undiscounted checks may retain duplicate copies of a voided line.
 MIN(CASE WHEN c.empty_discount_history=1 AND l.physical_versions=1 AND IS_FINITE(l.quantity) AND l.quantity>0
 AND l.gross_sales_cents>=0 AND l.net_sales_cents=l.gross_sales_cents
 AND v.invalid_void=0 AND v.void_quantity>0
 AND v.void_quantity<=n.quantity AND v.void_cents<=n.gross_sales_cents
 AND l.gross_sales_cents*v.void_quantity=v.void_cents*l.quantity
 AND (l.gross_sales_cents>0 OR n.quantity=v.void_quantity OR parent.item_jn IS NOT NULL)
 THEN 1 ELSE 0 END),
 -- A closed check can retain an allocated discount on a voided line. Require the
 -- ledger to cover every retained item's full quantity and gross amount in this case.
 MIN(CASE WHEN c.closed_without_applied_discount=1 AND l.physical_versions=1
 AND IS_FINITE(l.quantity) AND l.quantity>0 AND n.name_count=1 AND NULLIF(TRIM(l.item_name),'') IS NOT NULL
 AND (l.net_sales_cents BETWEEN 1 AND l.gross_sales_cents OR (l.gross_sales_cents=0 AND l.net_sales_cents=0))
 AND v.void_quantity=n.quantity AND v.void_cents=n.gross_sales_cents
 THEN 1 ELSE 0 END)) AS fully_voided,
 MIN(CASE WHEN c.empty_discount_history=1 AND l.physical_versions=1 AND IS_FINITE(l.quantity) AND l.quantity>=0
 AND l.gross_sales_cents>=0 AND l.net_sales_cents=l.gross_sales_cents
 THEN 1 ELSE 0 END) AS nonnegative_undiscounted_lines
 FROM check_documents c JOIN checked_lines l ON l.store_id_num=c.store_id_num AND l.busi_date=c.busi_date
 AND l.check_key=c.check_num AND l.order_key=c.order_key
 LEFT JOIN item_names_per_check n ON n.store_id_num=l.store_id_num AND n.busi_date=l.busi_date
 AND n.check_key=l.check_key AND n.order_key=l.order_key AND n.item_id=l.item_id
 LEFT JOIN void_by_item v ON v.store_id_num=l.store_id_num AND v.busi_date=l.busi_date
 AND v.check_num=l.check_key AND v.order_key=l.order_key AND v.item_id=l.item_id
 LEFT JOIN void_check_status vs ON vs.store_id_num=c.store_id_num AND vs.busi_date=c.busi_date
 AND vs.check_num=c.check_num AND vs.order_key=c.order_key
 LEFT JOIN checked_lines parent ON parent.store_id_num=l.store_id_num AND parent.busi_date=l.busi_date
 AND parent.check_key=l.check_key AND parent.order_key=l.order_key AND parent.timeslip_key=l.timeslip_key
 AND parent.item_jn=l.parent_jn AND parent.gross_sales_cents>0
 WHERE c.zero_total=1 AND (c.empty_discount_history=1 OR c.closed_without_applied_discount=1)
 AND c.is_refund=0 AND c.document_versions=1
 AND c.comp_unresolved=0 AND c.voids_unparsed=0
 AND vs.unknown_item_void=0 AND vs.invalid_void=0 AND vs.void_cents>0
 GROUP BY 1,2,3,4
 ),
 -- Use the whole bill, including products outside the selection, to distinguish
 -- voids already removed from retained lines from voids still included in them.
 item_void_amounts AS (
 SELECT n.*,v.void_quantity,v.void_cents,v.invalid_void,v.invalid_void_quantity,v.invalid_void_amount,
 CASE WHEN v.item_id IS NULL THEN 0
      WHEN v.void_quantity=n.quantity AND v.void_cents=n.gross_sales_cents THEN n.net_sales_cents
      WHEN n.net_sales_cents=n.gross_sales_cents THEN v.void_cents END AS known_net_void,
 CASE WHEN v.item_id IS NULL OR (v.invalid_void=0 AND n.name_count=1 AND
      v.void_quantity BETWEEN 0 AND n.quantity AND v.void_cents BETWEEN 0 AND n.gross_sales_cents)
      THEN 1 ELSE 0 END AS valid_item_void
 FROM item_names_per_check n LEFT JOIN void_by_item v ON v.store_id_num=n.store_id_num
 AND v.busi_date=n.busi_date AND v.check_num=n.check_key AND v.order_key=n.order_key AND v.item_id=n.item_id
 ),
 bill_void_totals AS (
 SELECT a.*,SUM(gross_sales_cents) OVER ck AS bill_gross,SUM(net_sales_cents) OVER ck AS bill_net,
 SUM(discounted_gross) OVER ck AS bill_discounted_gross,SUM(discounted_net) OVER ck AS bill_discounted_net,
 MIN(IF(gross_sales_cents=discounted_gross OR (void_quantity>=undiscounted_charge_quantity
   AND void_cents>=gross_sales_cents-discounted_gross),1,0)) OVER ck AS other_charges_voided,
 SUM(COALESCE(void_cents,0)) OVER ck AS bill_void_gross,
 SUM(COALESCE(known_net_void,0)) OVER ck AS known_bill_void_net,COUNT_IF(known_net_void IS NULL) OVER ck AS unknown_void_items,
 MIN(CASE WHEN COALESCE(void_cents,0)>net_sales_cents OR known_net_void<>COALESCE(void_cents,0)
          THEN 0 ELSE 1 END) OVER ck AS all_voids_can_be_at_gross,
 MIN(valid_charge) OVER ck AS valid_bill_lines,MIN(valid_item_void) OVER ck AS valid_bill_voids
 FROM item_void_amounts a WINDOW ck AS (PARTITION BY store_id_num,busi_date,check_key,order_key)
 ),
 selected_check_totals AS (
 SELECT l.store_id_num,l.busi_date,l.check_key,l.order_key,l.item_id,
 ${reviewDay ? "CAST(ROW(l.item_id,l.item_name) AS ROW(pos_id varchar,button_name varchar))" : "s.selection_index"} AS selection_index,
 ${isMapped ? "s.implicit" : includeCroissantDefaults ? "bread.is_default" : "false"} AS is_default_croissant,
 ${isMapped ? "s.component,s.weight," : "1 AS weight,"}
 ${parentIds.length ? "MAX(IF(s.parent_ids IS NOT NULL,1,0)) AS scoped_parent," : ""}
 MAX(l.bill_payment_unresolved) AS payment_unresolved,
 MIN(IF(l.gross_sales_cents>0,1,0)) AS all_lines_priced,
 MIN(IF(l.gross_sales_cents=0 AND l.net_sales_cents=0,1,0)) AS all_lines_free,
 SUM(IF(l.net_sales_cents<l.gross_sales_cents,l.quantity,0)) AS discounted_quantity,
 SUM(IF(l.net_sales_cents<l.gross_sales_cents,l.net_sales_cents,0)) AS discounted_net,
 SUM(l.quantity) AS quantity,SUM(l.net_sales_cents) AS net_sales_cents,SUM(l.gross_sales_cents) AS gross_sales_cents
 FROM ${reviewDay ? "checked_lines l" : isMapped ? mappedSource : rawSelectionSource}
 GROUP BY 1,2,3,4,5,6,7${isMapped ? ",8,9" : ""}
 ),
 selected_bill_voids AS (
 SELECT l.*,c.is_refund,c.is_cancelled,c.comp_unresolved,c.voids_unparsed,
 v.name_count,v.quantity AS item_quantity,v.gross_sales_cents AS item_gross,v.void_quantity,v.void_cents,v.invalid_void,
 v.invalid_void_quantity,v.invalid_void_amount,vs.unknown_item_void,vs.unknown_item_monetary_void,f.fully_voided,f.nonnegative_undiscounted_lines,
 -- With nonnegative line discounts, a final bill carrying their entire sum must
 -- include every discounted charge. If those charges alone exhaust its subtotal
 -- and the other priced lines are covered by voids, their identity is determined.
 -- Zero-price lines have no such monetary proof.
 CASE WHEN c.settled_discounted_bill=1 AND c.is_closed=1 AND c.is_refund=0 AND c.is_cancelled=0
 AND c.document_versions=1 AND c.comp_unresolved=0 AND c.voids_unparsed=0 AND vs.invalid_void=0 AND vs.unknown_item_void=0
 AND v.valid_bill_lines=1 AND v.other_charges_voided=1 AND vs.void_cents>0 AND l.all_lines_priced=1
 AND c.final_net_cents>0 AND c.final_net_cents<c.final_subtotal_cents
 AND v.bill_gross>c.final_subtotal_cents AND v.bill_discounted_gross=c.final_subtotal_cents
 AND v.bill_discounted_net=c.final_net_cents THEN true ELSE false END AS paid_discounted_lines,
 -- When the complete void ledger reconciles to the final gross, its quantities can
 -- be applied even if there is no unique allocation of the associated discount.
 CASE WHEN c.is_closed=1 AND c.is_refund=0 AND c.is_cancelled=0 AND c.document_versions=1
 AND c.voids_unparsed=0 AND vs.invalid_void=0 AND vs.unknown_item_void=0
 AND v.valid_bill_lines=1 AND v.valid_bill_voids=1 AND v.bill_void_gross=vs.void_cents
 AND v.bill_gross-v.bill_void_gross=c.final_subtotal_cents THEN true ELSE false END AS void_gross_reconciled,
 -- A paid bill whose retained gross AND net already balance has already removed
 -- earlier monetary voids. A zero-price void needs its own quantity evidence.
 CASE WHEN c.is_closed=1 AND c.is_refund=0 AND c.is_cancelled=0 AND c.document_versions=1
 AND c.comp_unresolved=0 AND c.voids_unparsed=0 AND vs.invalid_void=0 AND vs.unknown_item_void=0
 AND v.valid_bill_lines=1 AND v.void_cents>0 AND v.bill_gross=c.final_subtotal_cents AND v.bill_net=c.final_net_cents
 AND c.final_net_cents>0 THEN true ELSE false END AS void_already_removed,
 -- Full-line and undiscounted voids have a known net. If exactly one product has
 -- a partial discounted void, both final totals constrain its net to the cent.
 CASE WHEN c.bill_scope_known=1 AND c.is_closed=1 AND c.is_refund=0 AND c.is_cancelled=0 AND c.document_versions=1
 AND c.comp_unresolved=0 AND c.voids_unparsed=0 AND vs.invalid_void=0 AND vs.unknown_item_void=0
 AND v.valid_bill_lines=1 AND v.valid_bill_voids=1 AND v.void_cents IS NOT NULL
 AND v.bill_void_gross=vs.void_cents AND v.bill_gross-v.bill_void_gross=c.final_subtotal_cents
 THEN CASE
 -- If the check lost the full gross value of every void, no discount
 -- was lost on any void. This also resolves multiple discounted products.
 WHEN v.bill_net-c.final_net_cents=v.bill_void_gross AND v.all_voids_can_be_at_gross=1 THEN v.void_cents
 WHEN v.unknown_void_items=0 AND v.bill_net-v.known_bill_void_net=c.final_net_cents THEN v.known_net_void
 WHEN v.unknown_void_items=1 AND v.known_net_void IS NULL
 AND v.bill_net-v.known_bill_void_net-c.final_net_cents BETWEEN 0 AND v.void_cents
 AND v.net_sales_cents-(v.bill_net-v.known_bill_void_net-c.final_net_cents) BETWEEN 0 AND v.gross_sales_cents-v.void_cents
 THEN v.bill_net-v.known_bill_void_net-c.final_net_cents END END AS reconciled_net_void
 FROM selected_check_totals l
 JOIN check_documents c ON c.store_id_num=l.store_id_num AND c.busi_date=l.busi_date AND c.check_num=l.check_key AND c.order_key=l.order_key
 JOIN bill_void_totals v ON v.store_id_num=l.store_id_num AND v.busi_date=l.busi_date AND v.check_key=l.check_key AND v.order_key=l.order_key AND v.item_id=l.item_id
 LEFT JOIN void_check_status vs ON vs.store_id_num=l.store_id_num AND vs.busi_date=l.busi_date AND vs.check_num=l.check_key AND vs.order_key=l.order_key
 LEFT JOIN full_void_checks f ON f.store_id_num=l.store_id_num AND f.busi_date=l.busi_date AND f.check_num=l.check_key AND f.order_key=l.order_key
 ),
 receipt_values AS (
 SELECT s.*,
 CASE WHEN is_refund=1 OR is_cancelled=1 OR fully_voided=1 THEN 0
 WHEN paid_discounted_lines THEN discounted_quantity
 WHEN void_already_removed THEN quantity
 WHEN is_default_croissant AND void_quantity=item_quantity THEN 0
 ELSE quantity-COALESCE(void_quantity,0) END AS adjusted_quantity,
 CASE WHEN is_default_croissant OR is_cancelled=1 OR fully_voided=1 THEN 0
 WHEN paid_discounted_lines THEN discounted_net
 WHEN void_already_removed THEN net_sales_cents
 ELSE net_sales_cents-COALESCE(reconciled_net_void,void_cents,0) END AS adjusted_net,
 CASE WHEN payment_unresolved>0 OR voids_unparsed>0 OR unknown_item_void>0 THEN true
 WHEN paid_discounted_lines OR void_already_removed THEN false
 ${parentIds.length ? "WHEN scoped_parent=1 AND void_quantity>0 AND quantity<item_quantity THEN true" : ""}
 WHEN nonnegative_undiscounted_lines=1 AND fully_voided=0 AND net_sales_cents-COALESCE(void_cents,0)>0 THEN true
 WHEN invalid_void_quantity>0 OR (void_quantity IS NOT NULL AND (quantity<0 OR
   CASE WHEN is_default_croissant THEN void_quantity>item_quantity OR (void_cents>0 AND void_cents>item_gross) OR
     (void_quantity>0 AND void_quantity<item_quantity AND quantity<>item_quantity)
   ELSE name_count<>1 OR quantity<void_quantity OR (void_cents>0 AND gross_sales_cents<void_cents) END)) THEN true
 ELSE false END AS ambiguous_void,
 (void_quantity IS NOT NULL AND NOT paid_discounted_lines AND NOT void_already_removed AND
  net_sales_cents<>gross_sales_cents AND reconciled_net_void IS NULL) AS unknown_void_discount
 FROM selected_bill_voids s
 ),
 adjusted_check_totals AS (
 SELECT store_id_num,busi_date,check_key,order_key,selection_index,adjusted_quantity*weight AS adjusted_quantity,adjusted_net,
 CASE WHEN is_refund=1 OR is_cancelled=1 OR fully_voided=1 THEN false
 ELSE ambiguous_void OR (void_quantity>0 AND unknown_void_discount AND NOT void_gross_reconciled) END AS quantity_review,
 CASE WHEN is_default_croissant OR is_cancelled=1 OR fully_voided=1 THEN false
 WHEN all_lines_free=1 AND voids_unparsed=0 AND COALESCE(unknown_item_monetary_void,0)=0
   AND COALESCE(void_cents,0)=0 AND COALESCE(invalid_void_amount,0)=0 THEN false
 WHEN ambiguous_void OR comp_unresolved>0 OR invalid_void>0 OR unknown_void_discount
   OR (NOT paid_discounted_lines AND NOT void_already_removed AND gross_sales_cents<void_cents) THEN true
 ELSE false END AS net_review
 FROM receipt_values
 ),
 totals AS (
 SELECT store_id_num,busi_date,selection_index,SUM(IF(quantity_review,0,adjusted_quantity)) AS quantity,
 SUM(IF(net_review,0,adjusted_net)) AS net_sales_cents,MAX(IF(quantity_review OR net_review,1,0)) AS adjustment_unresolved,
 COUNT(DISTINCT IF(quantity_review,ROW(check_key,order_key),NULL)) AS quantity_review_checks,
 COUNT(DISTINCT IF(net_review,ROW(check_key,order_key),NULL)) AS net_review_checks
 FROM adjusted_check_totals GROUP BY 1,2,3
 )${shots.length ? ", " + shotPortionCtes(input, shots) : ""}
 SELECT 'coverage' AS row_type,${reviewDay ? "CAST(NULL AS varchar) AS pos_id,CAST(NULL AS varchar) AS button_name," : ""}CAST(c.store_id_num AS varchar) AS store_id,CAST(c.busi_date AS varchar) AS business_date,
 CAST(NULL AS varchar) AS selection_index,CAST(NULL AS varchar) AS quantity,CAST(NULL AS varchar) AS net_sales_cents,
 CAST(c.check_count AS varchar) AS check_count,CAST(c.checks_accounted_for AS varchar) AS item_check_count,
 CAST(GREATEST(c.check_conflict,COALESCE(i.line_conflict,0),CASE WHEN COALESCE(u.unkeyed_count,0)>0 THEN 1 ELSE 0 END) AS varchar) AS source_conflict,
 CAST(NULL AS varchar) AS adjustment_unresolved,CAST(NULL AS varchar) AS quantity_review_checks,CAST(NULL AS varchar) AS net_review_checks${shots.length ? ",CAST(NULL AS varchar) AS portion_unresolved" : ""}
 FROM source_checks c LEFT JOIN item_checks i ON i.store_id_num=c.store_id_num AND i.busi_date=c.busi_date
 LEFT JOIN unkeyed_lines u ON u.store_id_num=c.store_id_num AND u.busi_date=c.busi_date
 UNION ALL
 SELECT 'item',${reviewDay ? "selection_index.pos_id,selection_index.button_name," : ""}CAST(store_id_num AS varchar),CAST(busi_date AS varchar),${reviewDay ? "CAST(NULL AS varchar)" : "CAST(selection_index AS varchar)"},CAST(quantity AS varchar),CAST(net_sales_cents AS varchar),
 CAST(NULL AS varchar),CAST(NULL AS varchar),CAST(NULL AS varchar),CAST(adjustment_unresolved AS varchar),
 CAST(quantity_review_checks AS varchar),CAST(net_review_checks AS varchar)${shots.length ? ",CAST(portion_unresolved AS varchar) FROM displayed_totals" : " FROM totals"}`);
}
