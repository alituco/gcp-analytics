import { pool } from "../../../config/db";
import {
  streamAthenaQueryRows,
  type AthenaQueryRow,
} from "../../athena/athena.service";
import {
  assembleItemSalesRows,
  confirmedItemTotals,
  storeDayItemStatus,
} from "./itemSales.service";
import {
  buildItemSalesExportSql,
  buildMappingDayEvidenceSql,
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

async function dailyRoster(date: string) {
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
    stores.some((s) => !Number.isSafeInteger(s) || s < 1) ||
    new Set(stores).size !== stores.length ||
    rows.some(
      (r) =>
        !r.business_date ||
        !/^\d+$/.test(r.store_key) ||
        r.trans_count == null ||
        r.net_sales == null ||
        !Number.isFinite(Number(r.trans_count)) ||
        !Number.isFinite(Number(r.net_sales)),
    )
  )
    return null;
  const daily = rows.map((r) => ({
    storeId: Number(r.store_key),
    businessDate: date,
    transactions: Number(r.trans_count),
    netSales: Number(r.net_sales),
  }));
  return { stores, daily };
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
  const roster = await dailyRoster(date);
  if (
    !roster ||
    !sites.size ||
    [...sites].some((s) => !roster.stores.includes(s))
  )
    return evidence;
  const { stores, daily } = roster;
  for (
    let start = 0;
    start < candidates.length;
    start += ITEM_SALES_MAX_ITEMS
  ) {
    const chunk = candidates.slice(start, start + ITEM_SALES_MAX_ITEMS);
    // Automatic checks receive at most one unambiguous button per matching item ID.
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

export type ReviewDayEvidence = {
  complete: boolean;
  evidence: Map<string, CandidateEvidence>;
};

async function loadReviewDayEvidence(
  date: string,
  query: typeof streamAthenaQueryRows,
): Promise<ReviewDayEvidence> {
  const unavailable = {
    complete: false,
    evidence: new Map<string, CandidateEvidence>(),
  };
  if (date < ITEM_SALES_MIN_DATE || date >= centralToday()) return unavailable;
  const roster = await dailyRoster(date);
  if (!roster) return unavailable;
  const expected = new Set(roster.stores);
  const coverage = new Map<number, AthenaQueryRow>();
  const evidence = new Map<string, CandidateEvidence>();
  let outsideScope = false;
  await query(
    buildMappingDayEvidenceSql(date, new Date().toISOString().slice(0, 10)),
    async (page) => {
      for (const r of page) {
        if (r.business_date !== date || !expected.has(Number(r.store_id))) {
          outsideScope = true;
          continue;
        }
        if (r.row_type === "coverage") {
          coverage.set(Number(r.store_id), r);
          continue;
        }
        if (r.row_type !== "item")
          throw new Error("Unexpected receipt evidence row.");
        if (!r.pos_id || !r.button_name) continue;
        const pair = { itemId: r.pos_id, buttonName: r.button_name };
        const key = pairKey(pair);
        const total = evidence.get(key) ?? {
          ...pair,
          quantity: 0,
          netSalesCents: 0,
        };
        const row = confirmedItemTotals(r);
        total.quantity =
          total.quantity !== null &&
          row.quantity !== null &&
          row.quantityReviewChecks === 0
            ? total.quantity + row.quantity
            : null;
        total.netSalesCents =
          total.netSalesCents !== null &&
          row.netSalesCents !== null &&
          row.netReviewChecks === 0
            ? total.netSalesCents + row.netSalesCents
            : null;
        evidence.set(key, total);
      }
    },
    { timeoutMs: 70_000 },
  );
  if (
    outsideScope ||
    !coverage.size ||
    roster.daily.some(
      (d) => storeDayItemStatus(d, coverage.get(d.storeId)) !== "available",
    )
  )
    return unavailable;
  return { complete: true, evidence };
}

// The first review for a date loads all receipt pairs; subsequent searches
// share the same result (also while the first query is running).
const recentDays = new Map<
  string,
  { expires: number; data: Promise<ReviewDayEvidence> }
>();
export function reviewDayEvidence(
  date: string,
  query = streamAthenaQueryRows,
): Promise<ReviewDayEvidence> {
  const now = Date.now();
  const cached = recentDays.get(date);
  if (cached && cached.expires > now) return cached.data;
  for (const [key, entry] of recentDays)
    if (entry.expires <= now) recentDays.delete(key);
  if (recentDays.size >= 8) recentDays.delete(recentDays.keys().next().value!);
  const data = loadReviewDayEvidence(date, query).catch((err: unknown) => {
    console.warn(
      "[dunn/item-mapping-review] receipt evidence unavailable",
      date,
      err instanceof Error ? err.message : err,
    );
    return { complete: false, evidence: new Map<string, CandidateEvidence>() };
  });
  const entry = { expires: now + 5 * 60_000, data };
  recentDays.set(date, entry);
  void data.then((result) => {
    if (!result.complete) entry.expires = Date.now() + 30_000;
  });
  return data;
}
