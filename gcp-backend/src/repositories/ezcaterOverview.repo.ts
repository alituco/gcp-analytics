import { pool } from "../config/db";
import { orderExclusion } from "../services/ezcaterOverview/orderEligibility";
import {
  summarize,
  summarizeWeeks,
  type StoreRow,
  type OrderRow,
  type PaymentRow,
} from "../services/ezcaterOverview/summary";

export async function getEzcaterOverview(
  brand: string,
  allowed: number[],
  filters: { start: string; end: string; storeIds: number[] },
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const stores = (
      await client.query<StoreRow>(
        "SELECT id::int,store_key,display_name FROM public.stores WHERE brand_key=$1 AND id=ANY($2::bigint[]) ORDER BY display_name",
        [brand, allowed],
      )
    ).rows;
    const args = [brand, filters.storeIds, filters.start, filters.end];
    // Only verified store mappings from imported evidence grant access to money.
    const payments = (
      await client.query<PaymentRow>(
        `SELECT s.store_id::int,p.amount,p.advertising_total,p.sent_on::text AS payment_date
      FROM public.ezcater_portal_payments p JOIN public.ezcater_portal_source_snapshots s
      ON s.id=p.source_snapshot_id AND s.account_key=p.account_key AND s.payment_id=p.payment_id
      WHERE p.account_key=$1 AND s.brand_key=$1 AND s.store_id=ANY($2::bigint[]) AND p.sent_on BETWEEN $3::date AND $4::date`,
        args,
      )
    ).rows;
    const orders = (
      await client.query<OrderRow>(
        `SELECT s.store_id::int,e.net_earnings,e.raw_financial_row,
        left(e.raw_financial_row->>'Event Date',10) AS event_date
      FROM public.ezcater_portal_order_earnings e JOIN public.ezcater_portal_payments p
      ON p.account_key=e.account_key AND p.payment_id=e.source_payment_id
      JOIN public.ezcater_portal_source_snapshots s ON s.id=p.source_snapshot_id
      AND s.account_key=p.account_key AND s.payment_id=p.payment_id
      WHERE e.account_key=$1 AND s.brand_key=$1 AND s.store_id=ANY($2::bigint[])
      AND left(e.raw_financial_row->>'Event Date',10) BETWEEN $3::text AND $4::text`,
        args,
      )
    ).rows;
    const latest = (
      await client.query(
        `SELECT max(p.fetched_at) AS updated FROM public.ezcater_portal_payments p
      JOIN public.ezcater_portal_source_snapshots s ON s.id=p.source_snapshot_id AND s.account_key=p.account_key
      WHERE p.account_key=$1 AND s.brand_key=$1 AND s.store_id=ANY($2::bigint[])`,
        args.slice(0, 2),
      )
    ).rows[0].updated;
    const includedOrders = orders.filter(
      (order) => orderExclusion(order) === null,
    );
    const excludedOrders = orders.length - includedOrders.length;
    const result = summarize(
      stores.filter((s) => filters.storeIds.includes(s.id)),
      includedOrders,
      payments,
    );
    await client.query("COMMIT");
    return {
      ...result,
      weeks: summarizeWeeks(
        filters.start,
        filters.end,
        includedOrders,
        payments,
      ),
      excludedOrders,
      availableStores: stores,
      updatedAt: latest,
      start: filters.start,
      end: filters.end,
      brand,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
