import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../services/accessV2/sqlScope";
import { getAccessExecution } from "../services/accessV2/runtime";
import { pool } from "../config/db";

export const DUNN_REPORT_GROUPS = ["corporate", "zone_1", "zone_2"] as const;

export type DunnReportGroup = (typeof DUNN_REPORT_GROUPS)[number];

export type DunnDailyReportStore = {
  storeId: number;
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  isActive: boolean;
  comp: boolean;
  reportGroup: DunnReportGroup | null;
  displayOrder: number | null;
  lastBusinessDate: string | null;
};

export type DunnDailyReportMetricRow = {
  storeIdNum: number;
  businessDate: string;
  netSales: number;
  transactions: number;
};

type DbDunnStoreRow = {
  store_id: number | string;
  store_id_num: number | string;
  store_key: string;
  display_name: string;
  is_active: boolean;
  comp: boolean;
  report_group: string | null;
  display_order: number | string | null;
  last_business_date: string | null;
};

function parseReportGroup(value: unknown): DunnReportGroup | null {
  const normalized = String(value ?? "").trim();
  return DUNN_REPORT_GROUPS.includes(normalized as DunnReportGroup)
    ? (normalized as DunnReportGroup)
    : null;
}

function mapStore(row: DbDunnStoreRow): DunnDailyReportStore {
  return {
    storeId: Number(row.store_id),
    storeIdNum: Number(row.store_id_num),
    storeKey: row.store_key,
    displayName: row.display_name,
    isActive: row.is_active,
    comp: row.comp,
    reportGroup: parseReportGroup(row.report_group),
    displayOrder: row.display_order == null ? null : Number(row.display_order),
    lastBusinessDate: row.last_business_date,
  };
}

export async function listDunnDailyReportStores(
  includeInactive = false,
): Promise<DunnDailyReportStore[]> {
  const { rows } = await queryWithAccessScope<DbDunnStoreRow>(
    pool,
    "dunn_brothers",
    `
      SELECT
        s.id AS store_id,
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int AS store_id_num,
        s.store_key,
        s.display_name,
        s.is_active,
        s.comp,
        g.report_group,
        g.display_order,
        latest.last_business_date::text AS last_business_date
      FROM public.stores s
      LEFT JOIN public.dunn_daily_report_store_groups g
        ON g.store_id = s.id
       AND g.brand_key = s.brand_key
      LEFT JOIN LATERAL (
        SELECT max(d.business_date) AS last_business_date
        FROM public.dunn_daily_store_sales d
        WHERE d.brand_key = s.brand_key
          AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
          AND d.store_id = s.id
      ) latest ON true
      WHERE s.brand_key = 'dunn_brothers'
        AND ${postgresAccessPredicate({ store: "s.id" })}
        AND s.store_key ~ '^[0-9]+$'
        AND ($1::boolean OR s.is_active = true OR ${Boolean(getAccessExecution())})
      ORDER BY
        CASE g.report_group
          WHEN 'corporate' THEN 1
          WHEN 'zone_1' THEN 2
          WHEN 'zone_2' THEN 3
          ELSE 4
        END,
        g.display_order NULLS LAST,
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    `,
    [includeInactive],
  );

  return rows.map(mapStore);
}

export async function saveDunnDailyReportStoreOptions(
  options: Array<{
    storeIdNum: number;
    comp: boolean;
    reportGroup: DunnReportGroup | null;
    displayOrder: number | null;
  }>,
): Promise<number> {
  if (options.length === 0) return 0;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const requestedIds = options.map((option) => option.storeIdNum);
    const { rows } = await client.query<{
      id: number | string;
      store_id_num: number | string;
    }>(
      `
        SELECT
          id,
          COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0')::int AS store_id_num
        FROM public.stores
        WHERE brand_key = 'dunn_brothers'
          AND store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0')::int = ANY($1::int[])
      `,
      [requestedIds],
    );
    const storeIdByNumber = new Map(
      rows.map((row) => [Number(row.store_id_num), Number(row.id)]),
    );

    if (storeIdByNumber.size !== new Set(requestedIds).size) {
      const missing = [...new Set(requestedIds)].filter(
        (storeIdNum) => !storeIdByNumber.has(storeIdNum),
      );
      throw new Error(`unknown Dunn store IDs: ${missing.join(", ")}`);
    }

    const values = options.map((option) => ({
      store_id: storeIdByNumber.get(option.storeIdNum) as number,
      comp: option.comp,
      report_group: option.reportGroup,
      display_order: option.displayOrder,
    }));
    const valuesJson = JSON.stringify(values);

    await client.query(
      `
        WITH input AS (
          SELECT *
          FROM jsonb_to_recordset($1::jsonb) AS value(
            store_id bigint,
            comp boolean,
            report_group text,
            display_order integer
          )
        )
        UPDATE public.stores AS store
        SET comp = input.comp,
            updated_at = now()
        FROM input
        WHERE store.id = input.store_id
          AND store.brand_key = 'dunn_brothers'
          AND store.comp IS DISTINCT FROM input.comp
      `,
      [valuesJson],
    );

    await client.query(
      `
        WITH input AS (
          SELECT *
          FROM jsonb_to_recordset($1::jsonb) AS value(
            store_id bigint,
            comp boolean,
            report_group text,
            display_order integer
          )
        )
        DELETE FROM public.dunn_daily_report_store_groups AS store_group
        USING input
        WHERE store_group.store_id = input.store_id
          AND input.report_group IS NULL
      `,
      [valuesJson],
    );

    await client.query(
      `
        WITH input AS (
          SELECT *
          FROM jsonb_to_recordset($1::jsonb) AS value(
            store_id bigint,
            comp boolean,
            report_group text,
            display_order integer
          )
        )
        INSERT INTO public.dunn_daily_report_store_groups (
          store_id,
          brand_key,
          report_group,
          display_order
        )
        SELECT
          input.store_id,
          'dunn_brothers',
          input.report_group,
          input.display_order
        FROM input
        WHERE input.report_group IS NOT NULL
        ON CONFLICT (store_id) DO UPDATE SET
          report_group = EXCLUDED.report_group,
          display_order = EXCLUDED.display_order,
          updated_at = now()
      `,
      [valuesJson],
    );

    await client.query("COMMIT");
    return options.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getDunnDailyReportMetricRows(input: {
  startDate: string;
  endDate: string;
  storeIds: number[];
}): Promise<DunnDailyReportMetricRow[]> {
  if (input.storeIds.length === 0) return [];

  const { rows } = await queryWithAccessScope<{
    store_id_num: number | string;
    business_date: string;
    net_sales: number | string;
    trans_count: number | string;
  }>(
    pool,
    "dunn_brothers",
    `
      SELECT
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int AS store_id_num,
        d.business_date::text AS business_date,
        d.net_sales,
        d.trans_count
      FROM public.dunn_daily_store_sales d
      JOIN public.stores s
        ON s.id = d.store_id
       AND s.brand_key = d.brand_key
      WHERE d.brand_key = 'dunn_brothers'
        AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
        AND d.business_date >= $1::date
        AND d.business_date <= $2::date
        AND s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($3::int[])
      ORDER BY d.business_date, store_id_num
    `,
    [input.startDate, input.endDate, input.storeIds],
  );

  return rows.map((row) => ({
    storeIdNum: Number(row.store_id_num),
    businessDate: row.business_date,
    netSales: Number(row.net_sales),
    transactions: Number(row.trans_count),
  }));
}
