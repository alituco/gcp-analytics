import { pool } from "../../../config/db";
import {
  streamAthenaQueryRows,
  type AthenaQueryRow,
} from "../../athena/athena.service";
import { assembleItemSalesRows } from "./itemSales.service";
import {
  buildItemSalesExportSql,
  buildMappingReceiptIdentitiesSql,
} from "./queries";
import {
  pairKey,
  type Candidate,
  type CandidateEvidence,
} from "./mappingCandidates";
import {
  containsControlCharacters,
  assertDate,
  centralToday,
  ITEM_SALES_MAX_ITEMS,
  ITEM_SALES_MIN_DATE,
} from "./validation";

export async function receiptButtons(
  date: string,
  through: string,
): Promise<{ buttons: Candidate[]; sites: Set<number> }> {
  assertDate(date, "businessDate");
  const results: Candidate[] = [];
  const sites = new Set<number>();
  await streamAthenaQueryRows(
    buildMappingReceiptIdentitiesSql(date, through),
    async (rows) => {
      for (const r of rows)
        if (r.site !== null) sites.add(Number(r.site));
        else if (
          r.item_id &&
          r.button_name &&
          !containsControlCharacters(r.button_name)
        ) {
          results.push({ itemId: r.item_id, buttonName: r.button_name });
        }
    },
    { timeoutMs: 210_000 },
  );
  return { buttons: results, sites };
}

// Independent daily coverage plus the same receipt/void/discount calculation used by Item Sales.
// An incomplete store-day can provide a button for review but cannot prove a chain-wide total.
export async function receiptEvidence(
  date: string,
  through: string,
  candidates: Candidate[],
  sites: Set<number>,
  query = streamAthenaQueryRows,
) {
  const evidence = new Map<string, CandidateEvidence>();
  if (
    !candidates.length ||
    date < ITEM_SALES_MIN_DATE ||
    date >= centralToday()
  )
    return evidence;
  const { rows } = await pool.query<{
    store_key: string;
    business_date: string | null;
    trans_count: number;
    net_sales: string;
  }>(
    `SELECT s.store_key, d.business_date::text, d.trans_count, d.net_sales
     FROM public.stores s
     LEFT JOIN public.plum_ingestion_store_configs c ON (c.brand_key,c.store_id)=(s.brand_key,s.id)
     LEFT JOIN public.dunn_daily_store_sales d ON (d.brand_key,d.store_id)=(s.brand_key,s.id)
       AND d.business_date=$1::date
     WHERE s.brand_key='dunn_brothers' AND (c.enabled OR d.store_id IS NOT NULL)`,
    [date],
  );
  const stores = rows.map((r) => Number(r.store_key));
  if (
    !stores.length ||
    !sites.size ||
    [...sites].some((s) => !stores.includes(s)) ||
    rows.some((r) => !r.business_date || !/^\d+$/.test(r.store_key)) ||
    stores.some((s) => !Number.isSafeInteger(s) || s < 1) ||
    new Set(stores).size !== stores.length
  )
    return evidence;
  const daily = rows.map((r) => ({
    storeId: Number(r.store_key),
    businessDate: date,
    transactions: Number(r.trans_count),
    netSales: Number(r.net_sales),
  }));
  for (
    let start = 0;
    start < candidates.length;
    start += ITEM_SALES_MAX_ITEMS
  ) {
    const chunk = candidates.slice(start, start + ITEM_SALES_MAX_ITEMS);
    // Verification only receives unique same-ID candidates, so an ID identifies exactly one button here.
    const items = chunk.map((c) => ({
      itemId: c.itemId,
      itemName: c.buttonName.slice(0, 200),
      buttonNames: [c.buttonName],
    }));
    const input = { startDate: date, endDate: date, storeIds: stores, items };
    const sourceRows: AthenaQueryRow[] = [];
    await query(
      buildItemSalesExportSql({ ...input, sourceThroughDate: through }),
      async (page) => {
        sourceRows.push(...page);
      },
      { timeoutMs: 210_000 },
    );
    const totals = new Map(
      chunk.map((c) => [
        c.itemId,
        { ...c, quantity: 0, netSalesCents: 0, complete: true },
      ]),
    );
    for (const row of assembleItemSalesRows(input, sourceRows, daily, date)) {
      const total = totals.get(row.itemId)!;
      if (
        row.dataStatus !== "available" ||
        row.quantity === null ||
        row.netSalesCents === null
      )
        total.complete = false;
      else {
        total.quantity += row.quantity;
        total.netSalesCents += row.netSalesCents;
      }
    }
    for (const total of totals.values())
      if (total.complete) evidence.set(pairKey(total), total);
  }
  return evidence;
}
