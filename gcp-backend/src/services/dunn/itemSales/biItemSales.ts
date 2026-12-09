import { pool } from "../../../config/db";
import { itemSalesRowsToCsv } from "./itemSales.service";
import type { ItemSalesExportInput, ItemSelection } from "./types";
import {
  assertDate,
  centralToday,
  containsControlCharacters,
  ITEM_SALES_MAX_ITEMS,
  ITEM_SALES_MIN_DATE,
  ItemSalesInputError,
  validateExport,
  validateItems,
  validateStores,
} from "./validation";

type BiProduct = {
  code: string;
  name: string;
  quantity: string;
  netSales: string;
};

const codePattern = /^[0-9]{1,60}$/;
const decimalPattern = /^-?\d+(?:\.\d+)?$/;

export async function saveBiStoreDay(report: {
  storeId: number;
  businessDate: string;
  fetchedAt: string;
  items: BiProduct[];
}): Promise<boolean> {
  const { storeId, businessDate, fetchedAt, items } = report;
  validateStores([storeId]);
  assertDate(businessDate, "Report business date");
  if (
    !fetchedAt ||
    !Number.isFinite(Date.parse(fetchedAt)) ||
    !Array.isArray(items)
  )
    throw new Error("Invalid BI report metadata.");

  const codes = new Set<string>();
  for (const item of items) {
    if (
      !item ||
      typeof item.code !== "string" ||
      !codePattern.test(item.code) ||
      codes.has(item.code) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      containsControlCharacters(item.name) ||
      typeof item.quantity !== "string" ||
      !decimalPattern.test(item.quantity) ||
      typeof item.netSales !== "string" ||
      !decimalPattern.test(item.netSales)
    )
      throw new Error("BI report contains an invalid or duplicate product.");
    codes.add(item.code);
  }

  // Serialize competing refreshes of the same store-day. The time is captured
  // when the upstream request starts, so a slow older response cannot win.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const claim = await client.query(
      `INSERT INTO serving.dunn_bi_store_days AS d (store_number,business_date,fetched_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (store_number,business_date) DO UPDATE SET fetched_at=EXCLUDED.fetched_at
       WHERE d.fetched_at < EXCLUDED.fetched_at`,
      [storeId, businessDate, fetchedAt],
    );
    if (claim.rowCount) {
      await client.query(
        "DELETE FROM serving.dunn_bi_item_sales WHERE (store_number,business_date)=($1,$2)",
        [storeId, businessDate],
      );
      await client.query(
        `INSERT INTO serving.dunn_bi_item_sales (store_number,business_date,item_code,item_name,quantity,net_sales)
          SELECT $1,$2,code,name,quantity,"netSales"
          FROM jsonb_to_recordset($3::jsonb) AS p(code text,name text,quantity numeric,"netSales" numeric)`,
        [storeId, businessDate, JSON.stringify(items)],
      );
    }
    await client.query("COMMIT");
    return Boolean(claim.rowCount);
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function getBiItemSalesAvailability(storeIds: number[]) {
  const stores = validateStores(storeIds);
  const {
    rows: [row],
  } = await pool.query<{
    earliest: string | null;
    latest: string | null;
    updated: Date | null;
  }>(
    `SELECT min(business_date)::text AS earliest,max(business_date)::text AS latest,
        max(fetched_at) AS updated FROM serving.dunn_bi_store_days
      WHERE store_number=ANY($1::bigint[]) AND business_date BETWEEN $2::date AND $3::date`,
    [stores, ITEM_SALES_MIN_DATE, centralToday()],
  );
  return {
    availableFrom: row.earliest,
    availableThrough: row.latest,
    updatedAt: row.updated?.toISOString() ?? null,
  };
}

export async function searchBiItemSalesCatalog(input: {
  storeIds: number[];
  search?: string;
  ids?: string[];
}) {
  const stores = validateStores(input.storeIds);
  if (
    input.search !== undefined &&
    (typeof input.search !== "string" || input.search.length > 100)
  )
    throw new ItemSalesInputError("Search must be at most 100 characters.");
  if (
    input.ids !== undefined &&
    (!Array.isArray(input.ids) ||
      input.ids.length > ITEM_SALES_MAX_ITEMS ||
      input.ids.some(
        (id) => typeof id !== "string" || !/^(?:xf:)?[0-9]{1,60}$/.test(id),
      ))
  )
    throw new ItemSalesInputError("Paste up to 250 numeric xFormity codes.");
  const term = (input.search ?? "").trim();
  const codes = input.ids?.length
    ? input.ids.map((id) => id.replace(/^xf:/, ""))
    : /^(?:xf:)?[0-9]+$/.test(term)
      ? [term.replace(/^xf:/, "")]
      : null;
  const limit = codes ? ITEM_SALES_MAX_ITEMS : 200;
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const [availability, { rows }] = await Promise.all([
    getBiItemSalesAvailability(stores),
    pool.query<{
      code: string;
      name: string;
      first_seen: string;
      last_seen: string;
      stores: number;
    }>(
      `WITH scoped AS (
         SELECT item_code,item_name,store_number,business_date
         FROM serving.dunn_bi_item_sales
         WHERE store_number=ANY($1::bigint[])
           AND ($2::text[] IS NULL OR item_code=ANY($2))
           AND business_date BETWEEN $5::date AND $6::date
       ), products AS (
         SELECT item_code AS code,(array_agg(item_name ORDER BY business_date DESC,store_number))[1] AS name,
           min(business_date)::text AS first_seen,max(business_date)::text AS last_seen,
           count(distinct store_number)::int AS stores
         FROM scoped GROUP BY item_code
       ) SELECT * FROM products p WHERE $2::text[] IS NOT NULL OR NOT EXISTS
         (SELECT FROM unnest($3::text[]) w WHERE strpos(lower(p.name),w)=0)
       ORDER BY array_position($2,code),name,code LIMIT $4`,
      [stores, codes, words, limit + 1, ITEM_SALES_MIN_DATE, centralToday()],
    ),
  ]);
  return {
    ...availability,
    truncated: rows.length > limit,
    items: rows.slice(0, limit).map((r) => ({
      itemId: `xf:${r.code}`,
      xFormityCode: r.code,
      itemName: r.name,
      buttonNames: [r.name],
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      storeCount: r.stores,
    })),
  };
}

// BI identifies sales by product code alone. A saved group can contain a code
// before any store has sold it, or before a Plum mapping exists.
export function validateBiItems(values: unknown): ItemSelection[] {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > ITEM_SALES_MAX_ITEMS
  )
    throw new ItemSalesInputError(
      "Select between 1 and 250 xFormity products.",
    );
  const items = values.map((item: ItemSelection) => {
    if (
      !item ||
      typeof item.itemId !== "string" ||
      !/^xf:[0-9]{1,60}$/.test(item.itemId)
    )
      throw new ItemSalesInputError(
        "BI Tool exports require xFormity product codes.",
      );
    return { ...item, buttonNames: [] };
  });
  return validateItems(items, new Map());
}

export async function buildBiItemSalesCsv(
  raw: ItemSalesExportInput,
  trace?: { signal?: AbortSignal },
) {
  const input = validateExport(
    { ...raw, items: validateBiItems(raw.items) },
    ITEM_SALES_MIN_DATE,
    new Map(),
  );
  const today = centralToday();
  if (input.startDate > today)
    throw new ItemSalesInputError("The requested dates are in the future.");
  trace?.signal?.throwIfAborted();
  const { rows } = await pool.query<{
    date: string;
    store: string;
    store_name: string | null;
    code: string;
    name: string;
    available: boolean;
    quantity: string | null;
    net: string | null;
  }>(
    `WITH selected AS (SELECT code,label,n FROM unnest($4::text[],$5::text[]) WITH ORDINALITY AS i(code,label,n)),
    store_selection AS (SELECT unnest($1::bigint[]) AS store_number),
    store_names AS (
       SELECT ltrim(store_key,'0') AS key,min(display_name) AS name FROM public.stores
       WHERE brand_key='dunn_brothers' AND ltrim(store_key,'0')=ANY($7::text[]) GROUP BY 1
    ), labels AS (
      SELECT DISTINCT ON (item_code) item_code,item_name FROM serving.dunn_bi_item_sales
      WHERE store_number=ANY($1) AND item_code=ANY($4)
        AND business_date BETWEEN $8::date AND $6::date ORDER BY item_code,business_date DESC,store_number
    )
    SELECT ($2::date + nday)::text AS date,s.store_number::text AS store,sn.name AS store_name,
       i.code,coalesce(f.item_name,l.item_name,i.label) AS name,
       d.store_number IS NOT NULL AS available, f.quantity::text AS quantity, f.net_sales::text AS net
    FROM generate_series(0,$3::date-$2::date) nday CROSS JOIN store_selection s CROSS JOIN selected i
    LEFT JOIN store_names sn ON sn.key=s.store_number::text
    LEFT JOIN labels l ON l.item_code=i.code
    LEFT JOIN serving.dunn_bi_store_days d ON (d.store_number,d.business_date)=(s.store_number,$2::date+nday)
      AND d.business_date <= $6::date
    LEFT JOIN serving.dunn_bi_item_sales f ON (f.store_number,f.business_date,f.item_code)=(d.store_number,d.business_date,i.code)
    ORDER BY nday,s.store_number,i.n`,
    [
      input.storeIds,
      input.startDate,
      input.endDate,
      input.items.map((i) => i.itemId.slice(3)),
      input.items.map((i) => i.itemName),
      today,
      input.storeIds.map(String),
      ITEM_SALES_MIN_DATE,
    ],
  );
  trace?.signal?.throwIfAborted();
  let availableThrough: string | null = null;
  const missing = new Set<string>();
  const output = rows.map((r) => {
    if (r.available) availableThrough = r.date;
    else missing.add(`${r.date}/${r.store}`);
    const dataStatus = r.available
      ? ("available" as const)
      : r.date > today
        ? ("not_yet_available" as const)
        : ("missing_store_data" as const);
    return {
      codeSystem: "xformity" as const,
      businessDate: r.date,
      storeId: Number(r.store),
      storeName: r.store_name ?? input.storeNames?.[Number(r.store)] ?? r.store,
      itemId: r.code,
      itemName: r.name,
      quantity: r.available ? (r.quantity ?? "0") : null,
      exactNetSales: r.available ? formatBiMoney(r.net ?? "0") : undefined,
      netSalesCents: null,
      quantityReviewChecks: null,
      netReviewChecks: null,
      dataStatus,
    };
  });
  const warnings = missing.size
    ? [
        `BI Tool data is unavailable for ${missing.size} store/date combinations. Quantity and net sales are blank for those rows.`,
      ]
    : [];
  return {
    csv: itemSalesRowsToCsv(output),
    rowCount: rows.length,
    filename: `Dunn_BI_Item_Sales_${input.startDate}_to_${input.endDate}.csv`,
    availableThrough,
    generatedAt: new Date().toISOString(),
    warnings,
    queryExecutionId: null,
    dataScannedBytes: null,
  };
}

function formatBiMoney(raw: string) {
  const [whole, fraction = ""] = raw.split(".");
  return `${whole}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}
