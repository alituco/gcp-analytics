import "dotenv/config";

import { runAthenaQuery } from "../services/athena/athena.service";
import {
  getBrandStoresByIdNums,
  normalizeButtonName,
  normalizeItemId,
  upsertFactStoreDayItemSales,
} from "../repositories/cogs.repo";

const BRAND_KEY = process.env.COGS_BRAND_KEY ?? "rusty_taco";
const SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest";
const ATHENA_ITEMS_TABLE =
  process.env.COGS_ATHENA_ITEMS_TABLE ?? "gcp_bronze.plum_items_latest";
const CHUNK_SIZE = Number.parseInt(
  process.env.COGS_SALES_SYNC_CHUNK_SIZE ?? "5000",
  10,
);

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

function chunk<T>(arr: T[], size: number): T[][] {
  if (size <= 0) return [arr];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

function buildAthenaSql(startDate: string, endDate: string): string {
  return `
SELECT
  TRY_CAST(COALESCE(NULLIF(REGEXP_REPLACE(site_id, '^0+', ''), ''), '0') AS integer) AS store_id_num,
  CAST(busi_date AS date) AS business_date,
  COALESCE(NULLIF(TRIM(item_id), ''), '') AS item_id,
  LOWER(TRIM(COALESCE(button_name, ''))) AS button_name_norm,
  COALESCE(SUM(TRY_CAST(qty AS bigint)), 0) AS qty_sold,
  COALESCE(SUM(TRY_CAST(amount AS bigint)), 0) AS net_sales_cents
FROM ${ATHENA_ITEMS_TABLE}
WHERE restaurant = '${BRAND_KEY}'
  AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
  AND COALESCE(TRY_CAST(amount AS bigint), 0) >= 0
GROUP BY
  TRY_CAST(COALESCE(NULLIF(REGEXP_REPLACE(site_id, '^0+', ''), ''), '0') AS integer),
  CAST(busi_date AS date),
  COALESCE(NULLIF(TRIM(item_id), ''), ''),
  LOWER(TRIM(COALESCE(button_name, '')))
HAVING LOWER(TRIM(COALESCE(button_name, ''))) <> ''
`.trim();
}

async function main() {
  const { startDate, endDate } = resolveDateRange();

  console.log(
    `[cogs:sync-sales] start brand=${BRAND_KEY} source=${SOURCE_SYSTEM} range=${startDate}..${endDate}`,
  );

  const sql = buildAthenaSql(startDate, endDate);
  const rawRows = await runAthenaQuery(sql);

  const parsedRows = rawRows
    .map((row) => ({
      storeIdNum: toInt(row.store_id_num),
      businessDate: String(row.business_date ?? "").slice(0, 10),
      itemId: normalizeItemId(String(row.item_id ?? "")) ?? "",
      buttonNameNorm: normalizeButtonName(String(row.button_name_norm ?? "")),
      qtySold: toInt(row.qty_sold),
      netSalesCents: toInt(row.net_sales_cents),
    }))
    .filter(
      (row) =>
        row.storeIdNum > 0 &&
        isYmd(row.businessDate) &&
        row.buttonNameNorm.length > 0,
    );

  if (parsedRows.length === 0) {
    console.log("[cogs:sync-sales] no source rows returned from Athena");
    return;
  }

  const storeIds = [...new Set(parsedRows.map((row) => row.storeIdNum))].sort(
    (a, b) => a - b,
  );
  const stores = await getBrandStoresByIdNums(BRAND_KEY, storeIds);
  const storeIdByNum = new Map(
    stores.map((store) => [store.store_id_num, store.store_id]),
  );

  const upsertRows = parsedRows
    .map((row) => {
      const storeId = storeIdByNum.get(row.storeIdNum);
      if (!storeId) return null;
      return {
        storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
        qtySold: row.qtySold,
        netSalesCents: row.netSalesCents,
      };
    })
    .filter(
      (
        row,
      ): row is {
        storeId: number;
        businessDate: string;
        itemId: string;
        buttonNameNorm: string;
        qtySold: number;
        netSalesCents: number;
      } => row !== null,
    );

  if (upsertRows.length === 0) {
    console.log("[cogs:sync-sales] no rows matched active stores in Postgres");
    return;
  }

  const batches = chunk(upsertRows, Math.max(1, CHUNK_SIZE));
  let totalUpserted = 0;
  for (let i = 0; i < batches.length; i++) {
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

  console.log(
    `[cogs:sync-sales] done raw_rows=${rawRows.length} parsed_rows=${parsedRows.length} upsert_rows=${upsertRows.length} db_affected=${totalUpserted}`,
  );
}

main().catch((error) => {
  console.error("[cogs:sync-sales] failed", error);
  process.exit(1);
});
