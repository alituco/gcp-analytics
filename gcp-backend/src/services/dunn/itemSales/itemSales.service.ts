import { loadSelectionRegistry } from "./publishedXformityRules";
import type { XformityRegistry } from "./xformityRegistry";
import { searchItemCatalog } from "../../itemCatalog/itemCatalog.service";
import { pool } from "../../../config/db";
import {
  streamAthenaQueryRows,
  type AthenaQueryRow,
} from "../../athena/athena.service";
import { buildItemSalesExportSql } from "./queries";
import {
  assertDate,
  centralToday,
  ITEM_SALES_MAX_ROWS,
  ITEM_SALES_MIN_DATE,
  ItemSalesInputError,
  shiftDate,
  validateExport,
  validateStores,
} from "./validation";
import type {
  ItemSalesCatalogItem,
  ItemSalesDayCoverage,
  ItemSalesExportInput,
  ItemSalesExportRow,
} from "./types";

export { ItemSalesInputError } from "./validation";
export type {
  ItemSelection,
  ItemSalesCatalogItem,
  ItemSalesExportInput,
} from "./types";

const STORED_STORE_NUMBER_SQL =
  "CASE WHEN s.store_key ~ '^[0-9]+$' THEN s.store_key::bigint ELSE NULL END";

export async function getDunnItemSalesAvailability(
  storeIds: number[],
): Promise<{ availableThrough: string | null }> {
  if (!storeIds.length) return { availableThrough: null };
  const ids = validateStores(storeIds);
  const { rows } = await pool.query<{ available_through: string | null }>(
    `
    SELECT MAX(d.business_date)::text AS available_through
    FROM public.dunn_daily_store_sales d JOIN public.stores s ON s.id=d.store_id AND s.brand_key=d.brand_key
    WHERE d.brand_key='dunn_brothers' AND ${STORED_STORE_NUMBER_SQL}=ANY($1::bigint[])
      AND d.business_date >= $2::date AND d.business_date < $3::date`,
    [ids, ITEM_SALES_MIN_DATE, centralToday()],
  );
  return { availableThrough: rows[0]?.available_through ?? null };
}

async function dailyCoverage(
  input: ItemSalesExportInput,
): Promise<{ days: ItemSalesDayCoverage[]; names: Map<number, string> }> {
  const { rows } = await pool.query<{
    store_number: string;
    display_name: string;
    business_date: string | null;
    trans_count: number | null;
    net_sales: string | null;
  }>(
    `
    SELECT ${STORED_STORE_NUMBER_SQL}::text AS store_number,s.display_name,d.business_date::text,d.trans_count,d.net_sales::text
    FROM public.stores s LEFT JOIN public.dunn_daily_store_sales d ON d.store_id=s.id AND d.brand_key=s.brand_key
      AND d.business_date BETWEEN $2::date AND $3::date
    WHERE s.brand_key='dunn_brothers' AND ${STORED_STORE_NUMBER_SQL}=ANY($1::bigint[])`,
    [input.storeIds, input.startDate, input.endDate],
  );
  const names = new Map<number, string>();
  const days: ItemSalesDayCoverage[] = [];
  for (const row of rows) {
    const storeId = Number(row.store_number);
    names.set(storeId, row.display_name);
    if (row.business_date)
      days.push({
        storeId,
        businessDate: row.business_date,
        transactions: Number(row.trans_count),
        netSales: Number(row.net_sales),
      });
  }
  return { days, names };
}

export async function searchDunnItemSalesCatalog(input: {
  storeIds: number[];
  search?: string;
  ids?: string[];
}): Promise<{
  items: ItemSalesCatalogItem[];
  availableThrough: string | null;
  truncated: boolean;
}> {
  return searchItemCatalog("dunn_brothers", input);
}

function cell(value: string, isText = false): string {
  // CSV quoting alone does not prevent spreadsheet formula evaluation.
  const safe =
    isText && (/^[\s]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value))
      ? `'${value}`
      : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
type ItemSalesCsvRow = Omit<ItemSalesExportRow, "quantity"> & {
  quantity: number | string | null;
  exactNetSales?: string;
};

export function itemSalesRowsToCsv(rows: readonly ItemSalesCsvRow[]): string {
  const includeCodeSystem = rows.some((row) => row.codeSystem === "xformity");
  const header =
    "business_date,store_number,store_name,item_id,item_name,quantity_sold,net_item_sales,data_status,quantity_review_checks,net_review_checks";
  return `${[
    includeCodeSystem ? header + ",code_system" : header,
    ...rows.map((row) =>
      [
        cell(row.businessDate),
        cell(String(row.storeId)),
        cell(row.storeName, true),
        cell(row.itemId, true),
        cell(row.itemName, true),
        row.quantity === null ? "" : String(row.quantity),
        row.exactNetSales ??
          (row.netSalesCents === null
            ? ""
            : (row.netSalesCents / 100).toFixed(2)),
        row.dataStatus,
        row.quantityReviewChecks,
        row.netReviewChecks,
        ...(includeCodeSystem ? [row.codeSystem ?? "plum"] : []),
      ].join(","),
    ),
  ].join("\r\n")}\r\n`;
}

function finite(value: string | null | undefined, field: string): number {
  if (value == null || value === "" || !Number.isFinite(Number(value)))
    throw new Error(`Invalid source ${field}. Export was not generated.`);
  return Number(value);
}

const unavailableValues = {
  quantity: null,
  netSalesCents: null,
  quantityReviewChecks: null,
  netReviewChecks: null,
};

function reviewCount(value: string | null | undefined): number {
  const count = finite(value, "receipt review count");
  if (!Number.isSafeInteger(count) || count < 0)
    throw new Error(
      "Invalid source receipt review count. Export was not generated.",
    );
  return count;
}

export function confirmedItemTotals(total: AthenaQueryRow | undefined) {
  const hasReviewCounts =
    total &&
    ("quantity_review_checks" in total || "net_review_checks" in total);
  // Older source rows report one flag for the day and do not isolate confirmed receipts.
  if (
    total &&
    !hasReviewCounts &&
    finite(total.adjustment_unresolved, "adjustment flag") > 0
  )
    return {
      ...unavailableValues,
      dataStatus: "unresolved_adjustment" as const,
    };

  const quantityReviewChecks = hasReviewCounts
    ? reviewCount(total.quantity_review_checks)
    : 0;
  const netReviewChecks = hasReviewCounts
    ? reviewCount(total.net_review_checks)
    : 0;
  const quantity = total ? finite(total.quantity, "item quantity") : 0;
  const netSalesCents = total
    ? finite(total.net_sales_cents, "item net sales")
    : 0;
  if (!Number.isSafeInteger(netSalesCents))
    throw new Error("Item sales amount exceeds safe currency precision.");
  const dataStatus: ItemSalesExportRow["dataStatus"] =
    quantityReviewChecks || netReviewChecks
      ? "unresolved_adjustment"
      : "available";
  return {
    quantity,
    netSalesCents,
    quantityReviewChecks,
    netReviewChecks,
    dataStatus,
  };
}

export function storeDayItemStatus(
  day: ItemSalesDayCoverage | undefined,
  coverage: AthenaQueryRow | undefined,
): ItemSalesExportRow["dataStatus"] {
  if (!day) return "missing_store_data";
  if (!coverage)
    return day.transactions === 0 && day.netSales === 0
      ? "available"
      : "incomplete_item_data";
  if (finite(coverage.source_conflict, "source conflict") > 0)
    return "source_conflict";
  // Both counts include open checks. Every latest check needs a receipt/item
  // payload and the source must cover the daily sales transaction count.
  const checks = finite(coverage.check_count, "check count");
  return finite(coverage.item_check_count, "item check count") < checks ||
    checks < day.transactions
    ? "incomplete_item_data"
    : "available";
}

/** Coverage is conservative: independent store totals, all selected latest checks with items,
 * and no unresolved physical keys are required before synthesizing a zero.
 */
export function assembleItemSalesRows(
  input: ItemSalesExportInput,
  sourceRows: readonly AthenaQueryRow[],
  daily: readonly ItemSalesDayCoverage[],
  throughDate: string,
  names: ReadonlyMap<number, string> = new Map(),
  minimumDate = ITEM_SALES_MIN_DATE,
  rules?: XformityRegistry,
): ItemSalesExportRow[] {
  const validated = validateExport(input, minimumDate, rules);
  assertDate(throughDate, "throughDate");
  const allowed = new Set(validated.storeIds);
  const coverage = new Map<string, AthenaQueryRow>();
  const totals = new Map<string, AthenaQueryRow>();
  const days = new Map(
    daily.map((row) => [`${row.storeId}|${row.businessDate}`, row]),
  );
  for (const row of sourceRows) {
    const store = finite(row.store_id, "store ID"),
      date = String(row.business_date);
    if (
      !allowed.has(store) ||
      date < input.startDate ||
      date > input.endDate ||
      date > throughDate
    )
      throw new Error(
        "Source returned a store or date outside the export scope.",
      );
    const key = `${store}|${date}`;
    if (row.row_type === "coverage") {
      if (coverage.has(key))
        throw new Error("Source returned duplicate coverage rows.");
      coverage.set(key, row);
    } else if (row.row_type === "item") {
      const index = finite(row.selection_index, "item selection");
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= validated.items.length
      )
        throw new Error("Source returned an unknown item selection.");
      const itemKey = `${key}|${index}`;
      if (totals.has(itemKey))
        throw new Error("Source returned duplicate item totals.");
      totals.set(itemKey, row);
    } else throw new Error("Source returned an unexpected record type.");
  }
  const output: ItemSalesExportRow[] = [];
  for (
    let date = input.startDate;
    date <= input.endDate;
    date = shiftDate(date, 1)
  ) {
    for (const storeId of validated.storeIds) {
      const key = `${storeId}|${date}`,
        d = days.get(key),
        c = coverage.get(key);
      const dayStatus =
        date > throughDate ? "not_yet_available" : storeDayItemStatus(d, c);
      validated.items.forEach((item, index) => {
        let dataStatus: ItemSalesExportRow["dataStatus"] = dayStatus;
        if (dataStatus === "available" && !item.buttonNames.length)
          dataStatus = "unverified_item";
        const total = totals.get(`${key}|${index}`);
        if (dataStatus === "available" && total?.portion_unresolved === "1")
          dataStatus = "unresolved_portion";
        const mapped = item.itemId.startsWith("xf:");
        output.push({
          businessDate: date,
          storeId,
          storeName:
            input.storeNames?.[storeId] ??
            names.get(storeId) ??
            `Store ${storeId}`,
          itemId: mapped ? item.itemId.slice(3) : item.itemId,
          ...(mapped ? { codeSystem: "xformity" as const } : {}),
          itemName: item.itemName,
          ...(dataStatus === "available"
            ? confirmedItemTotals(total)
            : { ...unavailableValues, dataStatus }),
        });
      });
    }
  }
  return output;
}

export async function buildDunnItemSalesCsv(
  raw: ItemSalesExportInput,
  trace: {
    requestId: string;
    savedGroup?: { id: number; version: number };
    signal: AbortSignal;
  },
  registry?: XformityRegistry,
): Promise<{
  csv: string;
  rowCount: number;
  filename: string;
  availableThrough: string | null;
  generatedAt: string;
  warnings: string[];
  queryExecutionId: string;
  dataScannedBytes: number | null;
}> {
  const rules = registry ?? (await loadSelectionRegistry(raw.items));
  const input = validateExport(raw, ITEM_SALES_MIN_DATE, rules);
  const today = centralToday(),
    throughDate = [input.endDate, shiftDate(today, -1)].sort()[0];
  if (input.startDate > throughDate)
    throw new ItemSalesInputError(
      "This date range has not completed yet. Choose a start date before today.",
    );
  let stageStartedAt = performance.now();
  const log = (stage: string, details: object = {}) => {
    const now = performance.now();
    console.info(
      "[dunn/item-sales/export]",
      JSON.stringify({
        requestId: trace.requestId,
        stage,
        stageMs: Math.round(now - stageStartedAt),
        ...details,
      }),
    );
    stageStartedAt = now;
  };
  log("start", {
    startDate: input.startDate,
    endDate: input.endDate,
    storeIds: input.storeIds,
    itemIds: input.items.map((item) => item.itemId),
    group: trace.savedGroup,
  });
  trace.signal.throwIfAborted();
  const { days, names } = await dailyCoverage(input);
  log("coverage_complete");
  const sourceRows: AthenaQueryRow[] = [];
  const execution = await streamAthenaQueryRows(
    buildItemSalesExportSql(
      {
        ...input,
        endDate: throughDate,
        sourceThroughDate: new Date().toISOString().slice(0, 10),
      },
      rules,
    ),
    async (rows) => {
      sourceRows.push(...rows);
      if (sourceRows.length > ITEM_SALES_MAX_ROWS + 80_000)
        throw new Error(
          "The export source exceeded its row limit. Please select a smaller range.",
        );
    },
    {
      timeoutMs: 210_000,
      signal: trace.signal,
      onExecutionStage: (stage, queryExecutionId) =>
        log(`athena_${stage}`, { queryExecutionId }),
    },
  );
  log("result_pages_complete", {
    queryExecutionId: execution.queryExecutionId,
    sourceRows: execution.rowCount,
  });
  const rows = assembleItemSalesRows(
    input,
    sourceRows,
    days,
    throughDate,
    names,
    ITEM_SALES_MIN_DATE,
    rules,
  );
  const counts = new Map<string, number>();
  for (const row of rows)
    if (row.dataStatus !== "available")
      counts.set(row.dataStatus, (counts.get(row.dataStatus) ?? 0) + 1);
  const labels: Record<string, string> = {
    unresolved_portion:
      "rows have shot portions that could not be reconciled with a receipt void",
    missing_store_data: "rows have missing store data",
    incomplete_item_data: "rows have incomplete item data",
    unverified_item: "rows have an item ID that has not been verified",
    source_conflict: "rows have conflicting source records",
    not_yet_available: "rows are for days that have not completed",
  };
  const warnings = [...counts.entries()].map(([status, count]) => {
    const n = count.toLocaleString("en-US");
    if (status === "unresolved_adjustment")
      return `${n} item ${count === 1 ? "row has" : "rows have"} receipts under review. The quantity and net sales columns show confirmed amounts. The two review columns count the affected receipts for each measure.`;
    return `${n} ${labels[status]}. Quantities and sales are blank.`;
  });
  const availableThrough =
    days
      .filter((day) => day.businessDate <= throughDate)
      .map((day) => day.businessDate)
      .sort()
      .at(-1) ?? null;
  const csv = itemSalesRowsToCsv(rows);
  log("csv_complete", { rows: rows.length });
  return {
    csv,
    rowCount: rows.length,
    filename: `Dunn_Item_Sales_${input.startDate}_to_${input.endDate}.csv`,
    availableThrough,
    generatedAt: new Date().toISOString(),
    warnings,
    queryExecutionId: execution.queryExecutionId,
    dataScannedBytes: execution.dataScannedBytes,
  };
}
