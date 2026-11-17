import type { PoolClient } from "pg";

import { pool } from "../config/db";

export type CogsMappingStatus = "approved" | "unmapped" | "rejected";
export type CogsMappingSource = "item_id" | "button_name";
export type CogsCostSource = "store_override" | "brand_default";

export type DbCogsItem = {
  id: number;
  brand_key: string;
  canonical_name: string;
  category: string | null;
  catalog_version: string;
  uom: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type DbCogsItemListRow = {
  id: number;
  canonical_name: string;
  category: string | null;
  catalog_version: string;
  is_active: boolean;
};

export type DbCogsPosItemMap = {
  id: number;
  brand_key: string;
  source_system: string;
  store_id: number | null;
  item_id: string | null;
  button_name: string;
  button_name_norm: string;
  cogs_item_id: number | null;
  status: CogsMappingStatus;
  confidence: string | null;
  first_seen_date: string | null;
  last_seen_date: string | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type DbCogsMappingNote = {
  id: number;
  brand_key: string;
  source_system: string;
  item_id: string;
  button_name_norm: string;
  note: string;
  updated_by: number | null;
  updated_at: string;
  created_at: string;
};

export type DbCogsAttributionExclusion = {
  id: number;
  brand_key: string;
  source_system: string;
  item_id: string;
  button_name_norm: string;
  reason: string | null;
  updated_by: number | null;
  updated_at: string;
  created_at: string;
};

export type DbCogsComboParent = {
  id: number;
  brand_key: string;
  source_system: string;
  item_id: string;
  button_name_norm: string;
  reason: string | null;
  updated_by: number | null;
  updated_at: string;
  created_at: string;
};

export type DbCogsItemCost = {
  id: number;
  cogs_item_id: number;
  store_id: number | null;
  cost_cents: number;
  effective_start: string;
  effective_end: string | null;
  source: string;
  notes: string | null;
  created_by: number | null;
  created_at: string;
};

export type DbCogsStoreLookup = {
  store_id: number;
  store_id_num: number;
  store_key: string;
  store_name: string;
};

export type DbCogsUnmappedItemRow = {
  brand_key: string;
  source_system: string;
  store_id: number;
  store_id_num: number | null;
  store_name: string;
  item_id: string;
  button_name_norm: string;
  first_seen_date: string;
  last_seen_date: string;
  total_qty_sold: number;
  total_net_sales_cents: number;
  row_count: number;
};

export type DbCogsReviewCandidateRow = {
  item_id: string;
  button_name_norm: string;
  first_seen_date: string;
  last_seen_date: string;
  total_qty_sold: number;
  total_net_sales_cents: number;
  total_raw_net_sales_cents: number;
  total_attributed_net_sales_cents: number;
  row_count: number;
  distinct_button_count_for_item_id: number;
  is_zero_sales: boolean;
  is_standalone: boolean;
};

export type DbCogsMappedReviewRow = {
  id: number;
  brand_key: string;
  source_system: string;
  store_id: number | null;
  item_id: string | null;
  button_name: string;
  button_name_norm: string;
  cogs_item_id: number | null;
  status: CogsMappingStatus;
  confidence: string | null;
  first_seen_date: string | null;
  last_seen_date: string | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  total_qty_sold: number;
  total_net_sales_cents: number;
  total_raw_net_sales_cents: number;
  total_attributed_net_sales_cents: number;
  is_standalone: boolean;
};

export type DbCogsStoreDayByDayRow = {
  business_date: string;
  qty_sold: number;
  sales_cents: number;
  cogs_cents: number;
  food_cost_pct: string | null;
};

export type DbCogsStoreDayByStoreRow = {
  store_id: number;
  store_id_num: number;
  store_name: string;
  qty_sold: number;
  sales_cents: number;
  cogs_cents: number;
  food_cost_pct: string | null;
};

export type DbCogsStoreDaySummaryRow = {
  qty_sold: number;
  sales_cents: number;
  cogs_cents: number;
  food_cost_pct: string | null;
};

export type DbCogsItemMetricSummaryRow = {
  cogs_item_id: number;
  qty_sold: number;
  sales_cents: number;
  cogs_cents: number;
  food_cost_pct: string | null;
  avg_sales_cents: string | null;
  avg_cost_cents: string | null;
  gross_margin_cents: number;
  gross_margin_pct: string | null;
};

export type DbCogsItemDbPricingRow = {
  cost_cents: number | null;
  selling_price_cents: number | null;
};

export type DbCogsStoreItemBreakdownRow = {
  store_id: number;
  store_id_num: number;
  store_name: string;
  cogs_item_id: number;
  cogs_item_name: string;
  cogs_item_category: string | null;
  qty_sold: number;
  sales_cents: number;
  raw_net_sales_cents: number;
  attributed_net_sales_cents: number;
  combo_qty_sold: number;
  combo_attributed_net_sales_cents: number;
  combo_avg_sales_cents: string | null;
  cogs_cents: number;
  food_cost_pct: string | null;
  avg_sales_cents: string | null;
  avg_cost_cents: string | null;
  gross_margin_cents: number;
  gross_margin_pct: string | null;
  db_selling_price_cents: number | null;
  db_cost_cents: number | null;
};

export type DbCogsResolvedMapping = {
  cogs_item_id: number;
  mapping_source: CogsMappingSource;
  cost_cents: number | null;
  cost_source: CogsCostSource | null;
};

export type DbCogsMappedStandalonePriceRow = {
  store_id: number;
  business_date: string;
  item_id: string;
  button_name_norm: string;
  cogs_item_id: number | null;
  mapping_source: CogsMappingSource | null;
  selling_price_cents: number | null;
  price_source: CogsCostSource | null;
};

async function withClient<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

let ensureCogsMappingNoteSchemaPromise: Promise<void> | null = null;
let ensureCogsAttributionExclusionSchemaPromise: Promise<void> | null = null;
let ensureCogsComboParentSchemaPromise: Promise<void> | null = null;
let ensureCogsItemCatalogSchemaPromise: Promise<void> | null = null;
let ensureFactStoreDayItemSalesSchemaPromise: Promise<void> | null = null;

async function ensureCogsItemCatalogSchema(): Promise<void> {
  if (!ensureCogsItemCatalogSchemaPromise) {
    ensureCogsItemCatalogSchemaPromise = (async () => {
      await pool.query(`
        ALTER TABLE public.cogs_item
        ADD COLUMN IF NOT EXISTS catalog_version text
      `);

      await pool.query(`
        UPDATE public.cogs_item
        SET catalog_version = 'v2'
        WHERE catalog_version IS NULL
          OR btrim(catalog_version) = ''
      `);

      await pool.query(`
        ALTER TABLE public.cogs_item
        ALTER COLUMN catalog_version SET DEFAULT 'v2'
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS cogs_item_brand_catalog_lookup_idx
          ON public.cogs_item (brand_key, catalog_version, is_active, canonical_name, id)
      `);
    })().catch((error) => {
      ensureCogsItemCatalogSchemaPromise = null;
      throw error;
    });
  }

  await ensureCogsItemCatalogSchemaPromise;
}

async function ensureCogsMappingNoteSchema(): Promise<void> {
  if (!ensureCogsMappingNoteSchemaPromise) {
    ensureCogsMappingNoteSchemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.cogs_mapping_note (
          id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          brand_key text NOT NULL,
          source_system text NOT NULL,
          item_id text NOT NULL,
          button_name_norm text NOT NULL,
          note text NOT NULL,
          updated_by bigint NULL REFERENCES public.users(id) ON DELETE SET NULL,
          updated_at timestamptz NOT NULL DEFAULT now(),
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS cogs_mapping_note_uq_pair
          ON public.cogs_mapping_note (brand_key, source_system, item_id, button_name_norm)
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS cogs_mapping_note_brand_source_updated_idx
          ON public.cogs_mapping_note (brand_key, source_system, updated_at DESC)
      `);
    })().catch((error) => {
      ensureCogsMappingNoteSchemaPromise = null;
      throw error;
    });
  }

  await ensureCogsMappingNoteSchemaPromise;
}

async function ensureCogsAttributionExclusionSchema(): Promise<void> {
  if (!ensureCogsAttributionExclusionSchemaPromise) {
    ensureCogsAttributionExclusionSchemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.cogs_attribution_exclusion (
          id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          brand_key text NOT NULL,
          source_system text NOT NULL,
          item_id text NOT NULL,
          button_name_norm text NOT NULL,
          reason text NULL,
          updated_by bigint NULL REFERENCES public.users(id) ON DELETE SET NULL,
          updated_at timestamptz NOT NULL DEFAULT now(),
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS cogs_attribution_exclusion_uq_pair
          ON public.cogs_attribution_exclusion (brand_key, source_system, item_id, button_name_norm)
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS cogs_attribution_exclusion_brand_source_updated_idx
          ON public.cogs_attribution_exclusion (brand_key, source_system, updated_at DESC)
      `);
    })().catch((error) => {
      ensureCogsAttributionExclusionSchemaPromise = null;
      throw error;
    });
  }

  await ensureCogsAttributionExclusionSchemaPromise;
}

async function ensureCogsComboParentSchema(): Promise<void> {
  if (!ensureCogsComboParentSchemaPromise) {
    ensureCogsComboParentSchemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.cogs_combo_parent (
          id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          brand_key text NOT NULL,
          source_system text NOT NULL,
          item_id text NOT NULL,
          button_name_norm text NOT NULL,
          reason text NULL,
          updated_by bigint NULL REFERENCES public.users(id) ON DELETE SET NULL,
          updated_at timestamptz NOT NULL DEFAULT now(),
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS cogs_combo_parent_uq_pair
          ON public.cogs_combo_parent (brand_key, source_system, item_id, button_name_norm)
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS cogs_combo_parent_brand_source_updated_idx
          ON public.cogs_combo_parent (brand_key, source_system, updated_at DESC)
      `);
    })().catch((error) => {
      ensureCogsComboParentSchemaPromise = null;
      throw error;
    });
  }

  await ensureCogsComboParentSchemaPromise;
}

async function ensureFactStoreDayItemSalesSchema(): Promise<void> {
  if (!ensureFactStoreDayItemSalesSchemaPromise) {
    ensureFactStoreDayItemSalesSchemaPromise = (async () => {
      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ADD COLUMN IF NOT EXISTS raw_net_sales_cents bigint
      `);

      await pool.query(`
        UPDATE serving.fact_store_day_item_sales
        SET raw_net_sales_cents = net_sales_cents
        WHERE raw_net_sales_cents IS NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN raw_net_sales_cents SET DEFAULT 0
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN raw_net_sales_cents SET NOT NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ADD COLUMN IF NOT EXISTS attributed_net_sales_cents bigint
      `);

      await pool.query(`
        UPDATE serving.fact_store_day_item_sales
        SET attributed_net_sales_cents = net_sales_cents
        WHERE attributed_net_sales_cents IS NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN attributed_net_sales_cents SET DEFAULT 0
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN attributed_net_sales_cents SET NOT NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ADD COLUMN IF NOT EXISTS is_combo_child boolean
      `);

      await pool.query(`
        UPDATE serving.fact_store_day_item_sales
        SET is_combo_child = false
        WHERE is_combo_child IS NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN is_combo_child SET DEFAULT false
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN is_combo_child SET NOT NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ADD COLUMN IF NOT EXISTS is_combo_parent boolean
      `);

      await pool.query(`
        UPDATE serving.fact_store_day_item_sales
        SET is_combo_parent = false
        WHERE is_combo_parent IS NULL
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN is_combo_parent SET DEFAULT false
      `);

      await pool.query(`
        ALTER TABLE serving.fact_store_day_item_sales
        ALTER COLUMN is_combo_parent SET NOT NULL
      `);
    })().catch((error) => {
      ensureFactStoreDayItemSalesSchemaPromise = null;
      throw error;
    });
  }

  await ensureFactStoreDayItemSalesSchemaPromise;
}

function scopeClause(storeParamIndex: number, columnName = "store_id"): string {
  return `((
    $${storeParamIndex}::bigint IS NULL
    AND ${columnName} IS NULL
  ) OR ${columnName} = $${storeParamIndex}::bigint)`;
}

export function normalizeButtonName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeItemId(
  value: string | null | undefined,
): string | null {
  const trimmed = String(value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function getCogsItemById(
  cogsItemId: number,
): Promise<DbCogsItem | null> {
  await ensureCogsItemCatalogSchema();

  const { rows } = await pool.query<DbCogsItem>(
    `
      SELECT
        id,
        brand_key,
        canonical_name,
        category,
        catalog_version,
        uom,
        is_active,
        created_at::text,
        updated_at::text
      FROM public.cogs_item
      WHERE id = $1
      LIMIT 1
    `,
    [cogsItemId],
  );

  return rows[0] ?? null;
}

export async function listCogsItems(input: {
  brandKey: string;
  catalogVersion: string;
  search: string | null;
  limit: number;
}): Promise<DbCogsItemListRow[]> {
  await ensureCogsItemCatalogSchema();

  const search = (input.search ?? "").trim();
  const hasSearch = search.length > 0;

  const { rows } = await pool.query<DbCogsItemListRow>(
    `
      SELECT
        i.id,
        i.canonical_name,
        i.category,
        COALESCE(NULLIF(i.catalog_version, ''), 'v2') AS catalog_version,
        i.is_active
      FROM public.cogs_item i
      WHERE i.brand_key = $1
        AND COALESCE(NULLIF(i.catalog_version, ''), 'v2') = $2
        AND (
          $3::text = ''
          OR i.canonical_name ILIKE ('%' || $3::text || '%')
          OR COALESCE(i.category, '') ILIKE ('%' || $3::text || '%')
        )
      ORDER BY
        CASE WHEN i.is_active THEN 0 ELSE 1 END,
        i.canonical_name ASC,
        i.id ASC
      LIMIT $4
    `,
    [
      input.brandKey,
      input.catalogVersion,
      hasSearch ? search : "",
      input.limit,
    ],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    is_active: Boolean(row.is_active),
  }));
}

export async function getBrandStoresByIdNums(
  brandKey: string,
  storeIdNums: number[],
): Promise<DbCogsStoreLookup[]> {
  if (storeIdNums.length === 0) return [];

  const { rows } = await pool.query<DbCogsStoreLookup>(
    `
      SELECT
        s.id AS store_id,
        COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int AS store_id_num,
        s.store_key,
        COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name
      FROM public.stores s
      WHERE s.brand_key = $1
        AND s.is_active = true
        AND s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($2::int[])
      ORDER BY store_id_num
    `,
    [brandKey, storeIdNums],
  );

  return rows.map((r) => ({
    ...r,
    store_id: Number(r.store_id),
    store_id_num: Number(r.store_id_num),
  }));
}

export async function getBrandStoreByIdNum(
  brandKey: string,
  storeIdNum: number,
): Promise<DbCogsStoreLookup | null> {
  const rows = await getBrandStoresByIdNums(brandKey, [storeIdNum]);
  return rows[0] ?? null;
}

export async function listUnmappedItemSales(input: {
  brandKey: string;
  mappingSourceSystem: string;
  salesSourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
  minNetSalesCents: number;
  limit: number;
}): Promise<DbCogsUnmappedItemRow[]> {
  if (input.storeIdNums.length === 0) return [];

  const { rows } = await pool.query<DbCogsUnmappedItemRow>(
    `
      WITH filtered_sales AS (
        SELECT
          s.brand_key,
          s.source_system,
          s.store_id,
          COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int AS store_id_num,
          COALESCE(NULLIF(st.display_name, ''), st.store_key) AS store_name,
          COALESCE(NULLIF(TRIM(s.item_id), ''), '') AS item_id,
          s.button_name_norm,
          MIN(s.business_date)::text AS first_seen_date,
          MAX(s.business_date)::text AS last_seen_date,
          COALESCE(SUM(s.qty_sold), 0)::bigint AS total_qty_sold,
          COALESCE(SUM(s.net_sales_cents), 0)::bigint AS total_net_sales_cents,
          COUNT(*)::bigint AS row_count
        FROM serving.fact_store_day_item_sales s
        JOIN public.stores st
          ON st.id = s.store_id
        WHERE s.brand_key = $1
          AND s.source_system = $3
          AND s.business_date BETWEEN $4::date AND $5::date
          AND st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = ANY($6::int[])
          AND COALESCE(NULLIF(TRIM(s.item_id), ''), '') <> ''
        GROUP BY
          s.brand_key,
          s.source_system,
          s.store_id,
          COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int,
          COALESCE(NULLIF(st.display_name, ''), st.store_key),
          COALESCE(NULLIF(TRIM(s.item_id), ''), ''),
          s.button_name_norm
      )
      SELECT
        fs.brand_key,
        fs.source_system,
        fs.store_id,
        fs.store_id_num,
        fs.store_name,
        fs.item_id,
        fs.button_name_norm,
        fs.first_seen_date,
        fs.last_seen_date,
        fs.total_qty_sold,
        fs.total_net_sales_cents,
        fs.row_count
      FROM filtered_sales fs
      LEFT JOIN LATERAL (
        SELECT m.id
        FROM public.cogs_pos_item_map m
        WHERE m.brand_key = fs.brand_key
          AND m.source_system = $2
          AND m.status = 'approved'
          AND (m.store_id = fs.store_id OR m.store_id IS NULL)
          AND (
            (m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm)
            OR (m.item_id IS NULL AND m.button_name_norm = fs.button_name_norm)
          )
        ORDER BY
          CASE
            WHEN m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm THEN 0
            ELSE 1
          END,
          CASE WHEN m.store_id = fs.store_id THEN 0 ELSE 1 END,
          m.updated_at DESC,
          m.id DESC
        LIMIT 1
      ) resolved ON true
      WHERE resolved.id IS NULL
        AND fs.total_net_sales_cents > $7::bigint
      ORDER BY
        fs.total_net_sales_cents DESC,
        fs.total_qty_sold DESC,
        fs.last_seen_date DESC
      LIMIT $8
    `,
    [
      input.brandKey,
      input.mappingSourceSystem,
      input.salesSourceSystem,
      input.startDate,
      input.endDate,
      input.storeIdNums,
      input.minNetSalesCents,
      input.limit,
    ],
  );

  return rows.map((row) => ({
    ...row,
    store_id: Number(row.store_id),
    store_id_num:
      row.store_id_num === null || row.store_id_num === undefined
        ? null
        : Number(row.store_id_num),
    total_qty_sold: Number(row.total_qty_sold),
    total_net_sales_cents: Number(row.total_net_sales_cents),
    row_count: Number(row.row_count),
  }));
}

export async function listReviewCandidates(input: {
  brandKey: string;
  mappingSourceSystem: string;
  salesSourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
  isZeroSales?: boolean | null;
  limit: number;
}): Promise<DbCogsReviewCandidateRow[]> {
  if (input.storeIdNums.length === 0) return [];
  await ensureFactStoreDayItemSalesSchema();
  await ensureCogsAttributionExclusionSchema();
  await ensureCogsComboParentSchema();

  const { rows } = await pool.query<DbCogsReviewCandidateRow>(
    `
      WITH filtered_sales AS (
        SELECT
          COALESCE(NULLIF(TRIM(s.item_id), ''), '') AS item_id,
          s.button_name_norm,
          MIN(s.business_date)::text AS first_seen_date,
          MAX(s.business_date)::text AS last_seen_date,
          COALESCE(
            SUM(
              CASE
                WHEN s.qty_sold > 0 THEN s.qty_sold
                ELSE 0
              END
            ),
            0
          )::bigint AS total_qty_sold,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.raw_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.raw_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_raw_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_attributed_net_sales_cents,
          COALESCE(
            BOOL_OR(
              COALESCE(s.is_combo_child, false) OR COALESCE(s.is_combo_parent, false)
            ),
            false
          ) AS has_combo_activity,
          COUNT(*)::bigint AS row_count
        FROM serving.fact_store_day_item_sales s
        JOIN public.stores st
          ON st.id = s.store_id
        WHERE s.brand_key = $1
          AND s.source_system = $3
          AND s.business_date BETWEEN $4::date AND $5::date
          AND st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = ANY($6::int[])
          AND COALESCE(NULLIF(TRIM(s.item_id), ''), '') <> ''
        GROUP BY
          COALESCE(NULLIF(TRIM(s.item_id), ''), ''),
          s.button_name_norm
      ),
      item_stats AS (
        SELECT
          fs.item_id,
          COUNT(*)::int AS distinct_button_count_for_item_id
        FROM filtered_sales fs
        GROUP BY fs.item_id
      )
      SELECT
        fs.item_id,
        fs.button_name_norm,
        fs.first_seen_date,
        fs.last_seen_date,
        fs.total_qty_sold,
        fs.total_net_sales_cents,
        fs.total_raw_net_sales_cents,
        fs.total_attributed_net_sales_cents,
        (NOT COALESCE(fs.has_combo_activity, false)) AS is_standalone,
        fs.row_count,
        COALESCE(stats.distinct_button_count_for_item_id, 0) AS distinct_button_count_for_item_id,
        (fs.total_net_sales_cents <= 0) AS is_zero_sales
      FROM filtered_sales fs
      LEFT JOIN item_stats stats
        ON stats.item_id = fs.item_id
      LEFT JOIN LATERAL (
        SELECT m.id
        FROM public.cogs_pos_item_map m
        WHERE m.brand_key = $1
          AND m.source_system = $2
          AND m.status = 'approved'
          AND (
            (m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm)
            OR (m.item_id IS NULL AND m.button_name_norm = fs.button_name_norm)
          )
        ORDER BY
          CASE
            WHEN m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm THEN 0
            ELSE 1
          END,
          m.updated_at DESC,
          m.id DESC
        LIMIT 1
      ) resolved ON true
      LEFT JOIN LATERAL (
        SELECT m.id
        FROM public.cogs_pos_item_map m
        WHERE m.brand_key = $1
          AND m.source_system = $2
          AND m.status = 'rejected'
          AND m.store_id IS NULL
          AND (
            (m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm)
            OR (m.item_id IS NULL AND m.button_name_norm = fs.button_name_norm)
          )
        ORDER BY
          CASE
            WHEN m.item_id = fs.item_id AND m.button_name_norm = fs.button_name_norm THEN 0
            ELSE 1
          END,
          m.updated_at DESC,
          m.id DESC
        LIMIT 1
      ) rejected ON true
      LEFT JOIN LATERAL (
        SELECT e.id
        FROM public.cogs_attribution_exclusion e
        WHERE e.brand_key = $1
          AND e.source_system = $3
          AND (
            (e.item_id = fs.item_id AND e.button_name_norm = fs.button_name_norm)
            OR (e.item_id = '' AND e.button_name_norm = fs.button_name_norm)
          )
        ORDER BY
          CASE
            WHEN e.item_id = fs.item_id AND e.button_name_norm = fs.button_name_norm THEN 0
            ELSE 1
          END,
          e.updated_at DESC,
          e.id DESC
        LIMIT 1
      ) excluded ON true
      LEFT JOIN LATERAL (
        SELECT cp.id
        FROM public.cogs_combo_parent cp
        WHERE cp.brand_key = $1
          AND cp.source_system = $3
          AND (
            (cp.item_id = fs.item_id AND cp.button_name_norm = fs.button_name_norm)
            OR (cp.item_id = '' AND cp.button_name_norm = fs.button_name_norm)
          )
        ORDER BY
          CASE
            WHEN cp.item_id = fs.item_id AND cp.button_name_norm = fs.button_name_norm THEN 0
            ELSE 1
          END,
          cp.updated_at DESC,
          cp.id DESC
        LIMIT 1
      ) combo_parent ON true
      WHERE resolved.id IS NULL
        AND rejected.id IS NULL
        AND excluded.id IS NULL
        AND combo_parent.id IS NULL
        AND (
          $8::boolean IS NULL
          OR (fs.total_net_sales_cents <= 0) = $8::boolean
        )
      ORDER BY
        fs.total_net_sales_cents DESC,
        fs.total_qty_sold DESC,
        fs.last_seen_date DESC
      LIMIT $7
    `,
    [
      input.brandKey,
      input.mappingSourceSystem,
      input.salesSourceSystem,
      input.startDate,
      input.endDate,
      input.storeIdNums,
      input.limit,
      input.isZeroSales ?? null,
    ],
  );

  return rows.map((row) => ({
    ...row,
    total_qty_sold: Number(row.total_qty_sold),
    total_net_sales_cents: Number(row.total_net_sales_cents),
    total_raw_net_sales_cents: Number(row.total_raw_net_sales_cents),
    total_attributed_net_sales_cents: Number(
      row.total_attributed_net_sales_cents,
    ),
    row_count: Number(row.row_count),
    distinct_button_count_for_item_id: Number(
      row.distinct_button_count_for_item_id,
    ),
    is_zero_sales: Boolean(row.is_zero_sales),
    is_standalone: Boolean(row.is_standalone),
  }));
}

export async function listMappedRowsForReview(input: {
  brandKey: string;
  mappingSourceSystem: string;
  salesSourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
  cogsItemId: number | null;
  status: CogsMappingStatus | null;
  limit: number;
}): Promise<DbCogsMappedReviewRow[]> {
  if (input.storeIdNums.length === 0) return [];
  await ensureFactStoreDayItemSalesSchema();

  const { rows } = await pool.query<DbCogsMappedReviewRow>(
    `
      WITH sales_by_pair AS (
        SELECT
          COALESCE(NULLIF(TRIM(s.item_id), ''), '') AS item_id,
          s.button_name_norm,
          COALESCE(
            SUM(
              CASE
                WHEN s.qty_sold > 0 THEN s.qty_sold
                ELSE 0
              END
            ),
            0
          )::bigint AS total_qty_sold,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.raw_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.raw_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_raw_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents) > 0
                THEN COALESCE(s.attributed_net_sales_cents, s.net_sales_cents)
                ELSE 0
              END
            ),
            0
          )::bigint AS total_attributed_net_sales_cents,
          COALESCE(
            BOOL_OR(
              COALESCE(s.is_combo_child, false) OR COALESCE(s.is_combo_parent, false)
            ),
            false
          ) AS has_combo_activity
        FROM serving.fact_store_day_item_sales s
        JOIN public.stores st
          ON st.id = s.store_id
        WHERE s.brand_key = $1
          AND s.source_system = $3
          AND s.business_date BETWEEN $4::date AND $5::date
          AND st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = ANY($6::int[])
        GROUP BY
          COALESCE(NULLIF(TRIM(s.item_id), ''), ''),
          s.button_name_norm
      )
      SELECT
        m.id,
        m.brand_key,
        m.source_system,
        m.store_id,
        m.item_id,
        m.button_name,
        m.button_name_norm,
        m.cogs_item_id,
        m.status,
        m.confidence::text,
        m.first_seen_date::text,
        m.last_seen_date::text,
        m.reviewed_by,
        m.reviewed_at::text,
        m.created_at::text,
        m.updated_at::text,
        COALESCE(s.total_qty_sold, 0)::bigint AS total_qty_sold,
        COALESCE(s.total_net_sales_cents, 0)::bigint AS total_net_sales_cents,
        COALESCE(s.total_raw_net_sales_cents, 0)::bigint AS total_raw_net_sales_cents,
        COALESCE(s.total_attributed_net_sales_cents, 0)::bigint AS total_attributed_net_sales_cents,
        (NOT COALESCE(s.has_combo_activity, false)) AS is_standalone
      FROM public.cogs_pos_item_map m
      LEFT JOIN sales_by_pair s
        ON s.item_id = COALESCE(m.item_id, '')
       AND s.button_name_norm = m.button_name_norm
      WHERE m.brand_key = $1
        AND m.source_system = $2
        AND m.store_id IS NULL
        AND ($7::bigint IS NULL OR m.cogs_item_id = $7::bigint)
        AND ($8::text IS NULL OR m.status = $8::text)
      ORDER BY
        m.updated_at DESC,
        m.id DESC
      LIMIT $9
    `,
    [
      input.brandKey,
      input.mappingSourceSystem,
      input.salesSourceSystem,
      input.startDate,
      input.endDate,
      input.storeIdNums,
      input.cogsItemId,
      input.status,
      input.limit,
    ],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    store_id:
      row.store_id === null || row.store_id === undefined
        ? null
        : Number(row.store_id),
    cogs_item_id:
      row.cogs_item_id === null || row.cogs_item_id === undefined
        ? null
        : Number(row.cogs_item_id),
    reviewed_by:
      row.reviewed_by === null || row.reviewed_by === undefined
        ? null
        : Number(row.reviewed_by),
    total_qty_sold: Number(row.total_qty_sold),
    total_net_sales_cents: Number(row.total_net_sales_cents),
    total_raw_net_sales_cents: Number(row.total_raw_net_sales_cents),
    total_attributed_net_sales_cents: Number(
      row.total_attributed_net_sales_cents,
    ),
    is_standalone: Boolean(row.is_standalone),
  }));
}

export async function listMappingsByCogsItem(input: {
  brandKey: string;
  sourceSystem: string;
  cogsItemId: number;
  status: CogsMappingStatus | null;
}): Promise<DbCogsPosItemMap[]> {
  const { rows } = await pool.query<DbCogsPosItemMap>(
    `
      SELECT
        id,
        brand_key,
        source_system,
        store_id,
        item_id,
        button_name,
        button_name_norm,
        cogs_item_id,
        status,
        confidence::text,
        first_seen_date::text,
        last_seen_date::text,
        reviewed_by,
        reviewed_at::text,
        created_at::text,
        updated_at::text
      FROM public.cogs_pos_item_map
      WHERE brand_key = $1
        AND source_system = $2
        AND cogs_item_id = $3
        AND ($4::text IS NULL OR status = $4::text)
      ORDER BY updated_at DESC, id DESC
    `,
    [input.brandKey, input.sourceSystem, input.cogsItemId, input.status],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    store_id:
      row.store_id === null || row.store_id === undefined
        ? null
        : Number(row.store_id),
    cogs_item_id:
      row.cogs_item_id === null || row.cogs_item_id === undefined
        ? null
        : Number(row.cogs_item_id),
    reviewed_by:
      row.reviewed_by === null || row.reviewed_by === undefined
        ? null
        : Number(row.reviewed_by),
  }));
}

export async function resetMappingsAndCogsFact(input: {
  brandKey: string;
  sourceSystem: string;
}): Promise<{ deletedMappings: number; deletedCogsFactRows: number }> {
  return withClient(async (client) => {
    await client.query("BEGIN");
    try {
      const deletedMappings = await client.query(
        `
          DELETE FROM public.cogs_pos_item_map
          WHERE brand_key = $1
            AND source_system = $2
        `,
        [input.brandKey, input.sourceSystem],
      );
      const deletedFact = await client.query(
        `
          DELETE FROM serving.fact_store_day_item_cogs
          WHERE brand_key = $1
            AND source_system = $2
        `,
        [input.brandKey, input.sourceSystem],
      );
      await client.query("COMMIT");
      return {
        deletedMappings: deletedMappings.rowCount ?? 0,
        deletedCogsFactRows: deletedFact.rowCount ?? 0,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export async function upsertCogsPosItemMapping(input: {
  brandKey: string;
  sourceSystem: string;
  storeId: number | null;
  itemId: string | null;
  buttonName: string;
  buttonNameNorm: string;
  cogsItemId: number | null;
  status: CogsMappingStatus;
  confidence: number | null;
  firstSeenDate: string | null;
  lastSeenDate: string | null;
  reviewedByUserId: number;
}): Promise<DbCogsPosItemMap> {
  return withClient(async (client) => {
    await client.query("BEGIN");

    try {
      const lookupRow =
        input.itemId !== null
          ? await client.query<{ id: number }>(
              `
                SELECT id
                FROM public.cogs_pos_item_map
                WHERE brand_key = $1
                  AND source_system = $2
                  AND item_id = $3
                  AND button_name_norm = $4
                  AND ${scopeClause(5)}
                LIMIT 1
              `,
              [
                input.brandKey,
                input.sourceSystem,
                input.itemId,
                input.buttonNameNorm,
                input.storeId,
              ],
            )
          : await client.query<{ id: number }>(
              `
                SELECT id
                FROM public.cogs_pos_item_map
                WHERE brand_key = $1
                  AND source_system = $2
                  AND item_id IS NULL
                  AND button_name_norm = $3
                  AND ${scopeClause(4)}
                LIMIT 1
              `,
              [
                input.brandKey,
                input.sourceSystem,
                input.buttonNameNorm,
                input.storeId,
              ],
            );

      const existingId = lookupRow.rows[0]?.id;

      let saved: DbCogsPosItemMap | undefined;
      if (existingId) {
        const updated = await client.query<DbCogsPosItemMap>(
          `
            UPDATE public.cogs_pos_item_map
            SET
              item_id = $2,
              button_name = $3,
              button_name_norm = $4,
              cogs_item_id = $5,
              status = $6,
              confidence = $7,
              first_seen_date = $8,
              last_seen_date = $9,
              reviewed_by = $10,
              reviewed_at = now(),
              updated_at = now()
            WHERE id = $1
            RETURNING
              id,
              brand_key,
              source_system,
              store_id,
              item_id,
              button_name,
              button_name_norm,
              cogs_item_id,
              status,
              confidence::text,
              first_seen_date::text,
              last_seen_date::text,
              reviewed_by,
              reviewed_at::text,
              created_at::text,
              updated_at::text
          `,
          [
            existingId,
            input.itemId,
            input.buttonName,
            input.buttonNameNorm,
            input.cogsItemId,
            input.status,
            input.confidence,
            input.firstSeenDate,
            input.lastSeenDate,
            input.reviewedByUserId,
          ],
        );
        saved = updated.rows[0];
      } else {
        const inserted = await client.query<DbCogsPosItemMap>(
          `
            INSERT INTO public.cogs_pos_item_map (
              brand_key,
              source_system,
              store_id,
              item_id,
              button_name,
              button_name_norm,
              cogs_item_id,
              status,
              confidence,
              first_seen_date,
              last_seen_date,
              reviewed_by,
              reviewed_at,
              created_at,
              updated_at
            )
            VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10, $11,
              $12, now(), now(), now()
            )
            RETURNING
              id,
              brand_key,
              source_system,
              store_id,
              item_id,
              button_name,
              button_name_norm,
              cogs_item_id,
              status,
              confidence::text,
              first_seen_date::text,
              last_seen_date::text,
              reviewed_by,
              reviewed_at::text,
              created_at::text,
              updated_at::text
          `,
          [
            input.brandKey,
            input.sourceSystem,
            input.storeId,
            input.itemId,
            input.buttonName,
            input.buttonNameNorm,
            input.cogsItemId,
            input.status,
            input.confidence,
            input.firstSeenDate,
            input.lastSeenDate,
            input.reviewedByUserId,
          ],
        );
        saved = inserted.rows[0];
      }

      await client.query("COMMIT");
      if (!saved) throw new Error("failed to upsert cogs mapping");
      return saved;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export async function listCogsMappingNotes(input: {
  brandKey: string;
  sourceSystem: string;
  limit: number;
}): Promise<DbCogsMappingNote[]> {
  await ensureCogsMappingNoteSchema();

  const { rows } = await pool.query<DbCogsMappingNote>(
    `
      SELECT
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        note,
        updated_by,
        updated_at::text,
        created_at::text
      FROM public.cogs_mapping_note
      WHERE brand_key = $1
        AND source_system = $2
      ORDER BY updated_at DESC, id DESC
      LIMIT $3
    `,
    [input.brandKey, input.sourceSystem, input.limit],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  }));
}

export async function upsertCogsMappingNote(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
  note: string;
  updatedByUserId: number;
}): Promise<DbCogsMappingNote> {
  await ensureCogsMappingNoteSchema();

  const { rows } = await pool.query<DbCogsMappingNote>(
    `
      INSERT INTO public.cogs_mapping_note (
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        note,
        updated_by,
        updated_at,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, now(), now())
      ON CONFLICT (brand_key, source_system, item_id, button_name_norm)
      DO UPDATE SET
        note = EXCLUDED.note,
        updated_by = EXCLUDED.updated_by,
        updated_at = now()
      RETURNING
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        note,
        updated_by,
        updated_at::text,
        created_at::text
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.itemIdKey,
      input.buttonNameNorm,
      input.note,
      input.updatedByUserId,
    ],
  );

  const row = rows[0];
  if (!row) {
    throw new Error("failed to upsert cogs mapping note");
  }

  return {
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  };
}

export async function deleteCogsMappingNote(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
}): Promise<number> {
  await ensureCogsMappingNoteSchema();

  const result = await pool.query(
    `
      DELETE FROM public.cogs_mapping_note
      WHERE brand_key = $1
        AND source_system = $2
        AND item_id = $3
        AND button_name_norm = $4
    `,
    [input.brandKey, input.sourceSystem, input.itemIdKey, input.buttonNameNorm],
  );

  return result.rowCount ?? 0;
}

export async function listCogsAttributionExclusions(input: {
  brandKey: string;
  sourceSystem: string;
  limit: number;
}): Promise<DbCogsAttributionExclusion[]> {
  await ensureCogsAttributionExclusionSchema();

  const { rows } = await pool.query<DbCogsAttributionExclusion>(
    `
      SELECT
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at::text,
        created_at::text
      FROM public.cogs_attribution_exclusion
      WHERE brand_key = $1
        AND source_system = $2
      ORDER BY updated_at DESC, id DESC
      LIMIT $3
    `,
    [input.brandKey, input.sourceSystem, input.limit],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  }));
}

export async function upsertCogsAttributionExclusion(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
  reason: string | null;
  updatedByUserId: number | null;
}): Promise<DbCogsAttributionExclusion> {
  await ensureCogsAttributionExclusionSchema();

  const { rows } = await pool.query<DbCogsAttributionExclusion>(
    `
      INSERT INTO public.cogs_attribution_exclusion (
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, now(), now())
      ON CONFLICT (brand_key, source_system, item_id, button_name_norm)
      DO UPDATE SET
        reason = EXCLUDED.reason,
        updated_by = EXCLUDED.updated_by,
        updated_at = now()
      RETURNING
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at::text,
        created_at::text
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.itemIdKey,
      input.buttonNameNorm,
      input.reason,
      input.updatedByUserId,
    ],
  );

  const row = rows[0];
  if (!row) {
    throw new Error("failed to upsert cogs attribution exclusion");
  }

  return {
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  };
}

export async function deleteCogsAttributionExclusion(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
}): Promise<number> {
  await ensureCogsAttributionExclusionSchema();

  const result = await pool.query(
    `
      DELETE FROM public.cogs_attribution_exclusion
      WHERE brand_key = $1
        AND source_system = $2
        AND item_id = $3
        AND button_name_norm = $4
    `,
    [input.brandKey, input.sourceSystem, input.itemIdKey, input.buttonNameNorm],
  );

  return result.rowCount ?? 0;
}

export async function listCogsComboParents(input: {
  brandKey: string;
  sourceSystem: string;
  limit: number;
}): Promise<DbCogsComboParent[]> {
  await ensureCogsComboParentSchema();

  const { rows } = await pool.query<DbCogsComboParent>(
    `
      SELECT
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at::text,
        created_at::text
      FROM public.cogs_combo_parent
      WHERE brand_key = $1
        AND source_system = $2
      ORDER BY updated_at DESC, id DESC
      LIMIT $3
    `,
    [input.brandKey, input.sourceSystem, input.limit],
  );

  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  }));
}

export async function upsertCogsComboParent(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
  reason: string | null;
  updatedByUserId: number | null;
}): Promise<DbCogsComboParent> {
  await ensureCogsComboParentSchema();

  const { rows } = await pool.query<DbCogsComboParent>(
    `
      INSERT INTO public.cogs_combo_parent (
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, now(), now())
      ON CONFLICT (brand_key, source_system, item_id, button_name_norm)
      DO UPDATE SET
        reason = EXCLUDED.reason,
        updated_by = EXCLUDED.updated_by,
        updated_at = now()
      RETURNING
        id,
        brand_key,
        source_system,
        item_id,
        button_name_norm,
        reason,
        updated_by,
        updated_at::text,
        created_at::text
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.itemIdKey,
      input.buttonNameNorm,
      input.reason,
      input.updatedByUserId,
    ],
  );

  const row = rows[0];
  if (!row) {
    throw new Error("failed to upsert cogs combo parent");
  }

  return {
    ...row,
    id: Number(row.id),
    updated_by:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
  };
}

export async function deleteCogsComboParent(input: {
  brandKey: string;
  sourceSystem: string;
  itemIdKey: string;
  buttonNameNorm: string;
}): Promise<number> {
  await ensureCogsComboParentSchema();

  const result = await pool.query(
    `
      DELETE FROM public.cogs_combo_parent
      WHERE brand_key = $1
        AND source_system = $2
        AND item_id = $3
        AND button_name_norm = $4
    `,
    [input.brandKey, input.sourceSystem, input.itemIdKey, input.buttonNameNorm],
  );

  return result.rowCount ?? 0;
}

function addDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export async function createCogsItemCostVersion(input: {
  cogsItemId: number;
  storeId: number | null;
  costCents: number;
  effectiveStart: string;
  source: string;
  notes: string | null;
  createdByUserId: number;
}): Promise<DbCogsItemCost> {
  return withClient(async (client) => {
    await client.query("BEGIN");

    try {
      const nextStartResult = await client.query<{ next_start: string | null }>(
        `
          SELECT MIN(effective_start)::text AS next_start
          FROM public.cogs_item_cost
          WHERE cogs_item_id = $1
            AND ${scopeClause(2)}
            AND effective_start > $3::date
        `,
        [input.cogsItemId, input.storeId, input.effectiveStart],
      );

      const nextStart = nextStartResult.rows[0]?.next_start ?? null;
      const effectiveEnd = nextStart ? addDays(nextStart, -1) : null;

      await client.query(
        `
          UPDATE public.cogs_item_cost
          SET effective_end = ($3::date - INTERVAL '1 day')::date
          WHERE cogs_item_id = $1
            AND ${scopeClause(2)}
            AND effective_start < $3::date
            AND (effective_end IS NULL OR effective_end >= $3::date)
        `,
        [input.cogsItemId, input.storeId, input.effectiveStart],
      );

      const overlap = await client.query<{ id: number }>(
        `
          SELECT id
          FROM public.cogs_item_cost
          WHERE cogs_item_id = $1
            AND ${scopeClause(2)}
            AND daterange(
              effective_start,
              COALESCE(effective_end, 'infinity'::date),
              '[]'
            ) && daterange(
              $3::date,
              COALESCE($4::date, 'infinity'::date),
              '[]'
            )
          LIMIT 1
        `,
        [input.cogsItemId, input.storeId, input.effectiveStart, effectiveEnd],
      );

      if (overlap.rows[0]) {
        throw new Error("cost date range overlaps with an existing version");
      }

      const inserted = await client.query<DbCogsItemCost>(
        `
          INSERT INTO public.cogs_item_cost (
            cogs_item_id,
            store_id,
            cost_cents,
            effective_start,
            effective_end,
            source,
            notes,
            created_by,
            created_at
          )
          VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, now())
          RETURNING
            id,
            cogs_item_id,
            store_id,
            cost_cents,
            effective_start::text,
            effective_end::text,
            source,
            notes,
            created_by,
            created_at::text
        `,
        [
          input.cogsItemId,
          input.storeId,
          input.costCents,
          input.effectiveStart,
          effectiveEnd,
          input.source,
          input.notes,
          input.createdByUserId,
        ],
      );

      await client.query("COMMIT");
      const saved = inserted.rows[0];
      if (!saved) throw new Error("failed to create cogs cost version");
      return {
        ...saved,
        cogs_item_id: Number(saved.cogs_item_id),
        store_id:
          saved.store_id === null || saved.store_id === undefined
            ? null
            : Number(saved.store_id),
        cost_cents: Number(saved.cost_cents),
        created_by:
          saved.created_by === null || saved.created_by === undefined
            ? null
            : Number(saved.created_by),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export async function resolveCogsMappingForSale(input: {
  brandKey: string;
  sourceSystem: string;
  storeId: number;
  itemId: string | null;
  buttonNameNorm: string;
  businessDate: string;
}): Promise<DbCogsResolvedMapping | null> {
  const normalizedItemId = normalizeItemId(input.itemId);
  const { rows } = await pool.query<DbCogsResolvedMapping>(
    `
      WITH mapping_choice AS (
        SELECT
          m.cogs_item_id,
          CASE
            WHEN
              $4::text IS NOT NULL
              AND m.item_id = $4::text
              AND m.button_name_norm = $5
            THEN 'item_id'
            ELSE 'button_name'
          END::text AS mapping_source,
          CASE
            WHEN
              $4::text IS NOT NULL
              AND m.item_id = $4::text
              AND m.button_name_norm = $5
            THEN 0
            ELSE 1
          END AS match_rank,
          CASE
            WHEN m.store_id = $3::bigint THEN 0
            ELSE 1
          END AS scope_rank,
          m.updated_at,
          m.id
        FROM public.cogs_pos_item_map m
        WHERE m.brand_key = $1
          AND m.source_system = $2
          AND m.status = 'approved'
          AND (m.store_id = $3::bigint OR m.store_id IS NULL)
          AND (
            (
              $4::text IS NOT NULL
              AND m.item_id = $4::text
              AND m.button_name_norm = $5
            )
            OR (m.item_id IS NULL AND m.button_name_norm = $5)
          )
        ORDER BY match_rank, scope_rank, m.updated_at DESC, m.id DESC
        LIMIT 1
      ),
      cost_choice AS (
        SELECT
          c.cost_cents,
          CASE
            WHEN c.store_id = $3::bigint THEN 'store_override'
            ELSE 'brand_default'
          END::text AS cost_source,
          CASE WHEN c.store_id = $3::bigint THEN 0 ELSE 1 END AS scope_rank,
          c.effective_start,
          c.id
        FROM public.cogs_item_cost c
        JOIN mapping_choice m
          ON m.cogs_item_id = c.cogs_item_id
        WHERE (c.store_id = $3::bigint OR c.store_id IS NULL)
          AND c.effective_start <= $6::date
          AND (c.effective_end IS NULL OR c.effective_end >= $6::date)
        ORDER BY scope_rank, c.effective_start DESC, c.id DESC
        LIMIT 1
      )
      SELECT
        m.cogs_item_id,
        m.mapping_source::text AS mapping_source,
        c.cost_cents,
        c.cost_source::text AS cost_source
      FROM mapping_choice m
      LEFT JOIN cost_choice c ON true
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.storeId,
      normalizedItemId,
      input.buttonNameNorm,
      input.businessDate,
    ],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    cogs_item_id: Number(row.cogs_item_id),
    mapping_source: row.mapping_source,
    cost_cents:
      row.cost_cents === null || row.cost_cents === undefined
        ? null
        : Number(row.cost_cents),
    cost_source: row.cost_source,
  };
}

export async function resolveMappedStandalonePricesForSales(input: {
  brandKey: string;
  sourceSystem: string;
  rows: Array<{
    storeId: number;
    businessDate: string;
    itemId: string | null;
    buttonNameNorm: string;
  }>;
}): Promise<DbCogsMappedStandalonePriceRow[]> {
  if (input.rows.length === 0) return [];

  const payload = JSON.stringify(
    input.rows.map((row) => ({
      store_id: row.storeId,
      business_date: row.businessDate,
      item_id: normalizeItemId(row.itemId) ?? "",
      button_name_norm: normalizeButtonName(row.buttonNameNorm),
    })),
  );

  const { rows } = await pool.query<{
    store_id: number;
    business_date: string;
    item_id: string;
    button_name_norm: string;
    cogs_item_id: number | null;
    mapping_source: string | null;
    selling_price_cents: number | null;
    price_source: string | null;
  }>(
    `
      WITH src AS (
        SELECT DISTINCT
          x.store_id::bigint AS store_id,
          x.business_date::date AS business_date,
          COALESCE(x.item_id, '')::text AS item_id,
          x.button_name_norm::text AS button_name_norm
        FROM jsonb_to_recordset($3::jsonb) AS x(
          store_id bigint,
          business_date date,
          item_id text,
          button_name_norm text
        )
        WHERE x.store_id IS NOT NULL
          AND x.business_date IS NOT NULL
          AND COALESCE(x.button_name_norm, '') <> ''
      ),
      mapping_ranked AS (
        SELECT
          s.store_id,
          s.business_date,
          s.item_id,
          s.button_name_norm,
          m.cogs_item_id,
          CASE
            WHEN s.item_id <> ''
              AND m.item_id = s.item_id
              AND m.button_name_norm = s.button_name_norm
            THEN 'item_id'
            ELSE 'button_name'
          END::text AS mapping_source,
          ROW_NUMBER() OVER (
            PARTITION BY s.store_id, s.business_date, s.item_id, s.button_name_norm
            ORDER BY
              CASE
                WHEN s.item_id <> ''
                  AND m.item_id = s.item_id
                  AND m.button_name_norm = s.button_name_norm
                THEN 0
                ELSE 1
              END,
              CASE WHEN m.store_id = s.store_id THEN 0 ELSE 1 END,
              m.updated_at DESC,
              m.id DESC
          ) AS rn
        FROM src s
        JOIN public.cogs_pos_item_map m
          ON m.brand_key = $1
         AND m.source_system = $2
         AND m.status = 'approved'
         AND (m.store_id = s.store_id OR m.store_id IS NULL)
         AND (
           (
             s.item_id <> ''
             AND m.item_id = s.item_id
             AND m.button_name_norm = s.button_name_norm
           )
           OR (m.item_id IS NULL AND m.button_name_norm = s.button_name_norm)
         )
      ),
      mapping_choice AS (
        SELECT
          store_id,
          business_date,
          item_id,
          button_name_norm,
          cogs_item_id,
          mapping_source
        FROM mapping_ranked
        WHERE rn = 1
      ),
      price_ranked AS (
        SELECT
          mc.store_id,
          mc.business_date,
          mc.item_id,
          mc.button_name_norm,
          NULLIF(
            substring(
              COALESCE(c.notes, '')
              FROM 'menuItemPriceCents=([0-9]+|null)'
            ),
            'null'
          )::bigint AS selling_price_cents,
          CASE
            WHEN c.store_id = mc.store_id THEN 'store_override'
            ELSE 'brand_default'
          END::text AS price_source,
          ROW_NUMBER() OVER (
            PARTITION BY mc.store_id, mc.business_date, mc.item_id, mc.button_name_norm
            ORDER BY
              CASE WHEN c.store_id = mc.store_id THEN 0 ELSE 1 END,
              c.effective_start DESC,
              c.id DESC
          ) AS rn
        FROM mapping_choice mc
        JOIN public.cogs_item_cost c
          ON c.cogs_item_id = mc.cogs_item_id
         AND (c.store_id = mc.store_id OR c.store_id IS NULL)
         AND c.effective_start <= mc.business_date
         AND (c.effective_end IS NULL OR c.effective_end >= mc.business_date)
      ),
      price_choice AS (
        SELECT
          store_id,
          business_date,
          item_id,
          button_name_norm,
          selling_price_cents,
          price_source
        FROM price_ranked
        WHERE rn = 1
      )
      SELECT
        s.store_id,
        s.business_date::text AS business_date,
        s.item_id,
        s.button_name_norm,
        mc.cogs_item_id,
        mc.mapping_source::text AS mapping_source,
        pc.selling_price_cents,
        pc.price_source::text AS price_source
      FROM src s
      LEFT JOIN mapping_choice mc
        ON mc.store_id = s.store_id
       AND mc.business_date = s.business_date
       AND mc.item_id = s.item_id
       AND mc.button_name_norm = s.button_name_norm
      LEFT JOIN price_choice pc
        ON pc.store_id = s.store_id
       AND pc.business_date = s.business_date
       AND pc.item_id = s.item_id
       AND pc.button_name_norm = s.button_name_norm
    `,
    [input.brandKey, input.sourceSystem, payload],
  );

  return rows.map((row) => ({
    store_id: Number(row.store_id),
    business_date: String(row.business_date ?? "").slice(0, 10),
    item_id: row.item_id ?? "",
    button_name_norm: row.button_name_norm ?? "",
    cogs_item_id:
      row.cogs_item_id === null || row.cogs_item_id === undefined
        ? null
        : Number(row.cogs_item_id),
    mapping_source:
      row.mapping_source === "item_id" || row.mapping_source === "button_name"
        ? row.mapping_source
        : null,
    selling_price_cents:
      row.selling_price_cents === null || row.selling_price_cents === undefined
        ? null
        : Number(row.selling_price_cents),
    price_source:
      row.price_source === "store_override" ||
      row.price_source === "brand_default"
        ? row.price_source
        : null,
  }));
}

export async function getStoreDayCogsMetrics(input: {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
}): Promise<{
  summary: DbCogsStoreDaySummaryRow;
  byDay: DbCogsStoreDayByDayRow[];
  byStore: DbCogsStoreDayByStoreRow[];
}> {
  if (input.storeIdNums.length === 0) {
    return {
      summary: {
        qty_sold: 0,
        sales_cents: 0,
        cogs_cents: 0,
        food_cost_pct: null,
      },
      byDay: [],
      byStore: [],
    };
  }

  const params = [
    input.brandKey,
    input.sourceSystem,
    input.startDate,
    input.endDate,
    input.storeIdNums,
  ];

  const [summaryRes, byDayRes, byStoreRes] = await Promise.all([
    pool.query<DbCogsStoreDaySummaryRow>(
      `
        SELECT
          COALESCE(SUM(f.qty_sold), 0)::bigint AS qty_sold,
          COALESCE(SUM(f.sales_cents), 0)::bigint AS sales_cents,
          COALESCE(SUM(f.cogs_cents), 0)::bigint AS cogs_cents,
          CASE
            WHEN COALESCE(SUM(f.sales_cents), 0) = 0 THEN NULL
            ELSE ROUND(
              (SUM(f.cogs_cents)::numeric / SUM(f.sales_cents)::numeric) * 100,
              2
            )::text
          END AS food_cost_pct
        FROM serving.fact_store_day_item_cogs f
        JOIN public.stores s
          ON s.id = f.store_id
        WHERE f.brand_key = $1
          AND f.source_system = $2
          AND f.business_date BETWEEN $3::date AND $4::date
          AND s.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($5::int[])
      `,
      params,
    ),
    pool.query<DbCogsStoreDayByDayRow>(
      `
        SELECT
          f.business_date::text,
          COALESCE(SUM(f.qty_sold), 0)::bigint AS qty_sold,
          COALESCE(SUM(f.sales_cents), 0)::bigint AS sales_cents,
          COALESCE(SUM(f.cogs_cents), 0)::bigint AS cogs_cents,
          CASE
            WHEN COALESCE(SUM(f.sales_cents), 0) = 0 THEN NULL
            ELSE ROUND(
              (SUM(f.cogs_cents)::numeric / SUM(f.sales_cents)::numeric) * 100,
              2
            )::text
          END AS food_cost_pct
        FROM serving.fact_store_day_item_cogs f
        JOIN public.stores s
          ON s.id = f.store_id
        WHERE f.brand_key = $1
          AND f.source_system = $2
          AND f.business_date BETWEEN $3::date AND $4::date
          AND s.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($5::int[])
        GROUP BY f.business_date
        ORDER BY f.business_date
      `,
      params,
    ),
    pool.query<DbCogsStoreDayByStoreRow>(
      `
        SELECT
          f.store_id,
          COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int AS store_id_num,
          COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
          COALESCE(SUM(f.qty_sold), 0)::bigint AS qty_sold,
          COALESCE(SUM(f.sales_cents), 0)::bigint AS sales_cents,
          COALESCE(SUM(f.cogs_cents), 0)::bigint AS cogs_cents,
          CASE
            WHEN COALESCE(SUM(f.sales_cents), 0) = 0 THEN NULL
            ELSE ROUND(
              (SUM(f.cogs_cents)::numeric / SUM(f.sales_cents)::numeric) * 100,
              2
            )::text
          END AS food_cost_pct
        FROM serving.fact_store_day_item_cogs f
        JOIN public.stores s
          ON s.id = f.store_id
        WHERE f.brand_key = $1
          AND f.source_system = $2
          AND f.business_date BETWEEN $3::date AND $4::date
          AND s.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($5::int[])
        GROUP BY f.store_id, s.store_key, s.display_name
        ORDER BY store_id_num
      `,
      params,
    ),
  ]);

  const summary = summaryRes.rows[0] ?? {
    qty_sold: 0,
    sales_cents: 0,
    cogs_cents: 0,
    food_cost_pct: null,
  };

  return {
    summary: {
      qty_sold: Number(summary.qty_sold),
      sales_cents: Number(summary.sales_cents),
      cogs_cents: Number(summary.cogs_cents),
      food_cost_pct: summary.food_cost_pct,
    },
    byDay: byDayRes.rows.map((row) => ({
      ...row,
      qty_sold: Number(row.qty_sold),
      sales_cents: Number(row.sales_cents),
      cogs_cents: Number(row.cogs_cents),
    })),
    byStore: byStoreRes.rows.map((row) => ({
      ...row,
      store_id: Number(row.store_id),
      store_id_num: Number(row.store_id_num),
      qty_sold: Number(row.qty_sold),
      sales_cents: Number(row.sales_cents),
      cogs_cents: Number(row.cogs_cents),
    })),
  };
}

export async function getStoreItemCogsMetrics(input: {
  brandKey: string;
  mappingSourceSystem: string;
  salesSourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNum: number;
}): Promise<DbCogsStoreItemBreakdownRow[]> {
  const params = [
    input.brandKey,
    input.mappingSourceSystem,
    input.salesSourceSystem,
    input.startDate,
    input.endDate,
    input.storeIdNum,
  ];

  const { rows } = await pool.query<DbCogsStoreItemBreakdownRow>(
    `
      WITH sales_rows AS (
        SELECT
          s.store_id,
          st.store_key,
          st.display_name,
          s.business_date,
          COALESCE(s.item_id, '') AS item_id,
          s.button_name_norm,
          s.qty_sold,
          COALESCE(s.raw_net_sales_cents, s.net_sales_cents) AS raw_net_sales_cents,
          COALESCE(s.attributed_net_sales_cents, s.net_sales_cents) AS attributed_net_sales_cents
        FROM serving.fact_store_day_item_sales s
        JOIN public.stores st
          ON st.id = s.store_id AND st.brand_key = s.brand_key
        WHERE s.brand_key = $1
          AND s.source_system = $3
          AND s.business_date BETWEEN $4::date AND $5::date
          AND st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = $6::int
      ),
      resolved_sales AS (
        SELECT
          sr.store_id,
          sr.store_key,
          sr.display_name,
          resolved.cogs_item_id,
          sr.qty_sold,
          sr.raw_net_sales_cents,
          sr.attributed_net_sales_cents,
          (sr.qty_sold * resolved.cost_cents)::bigint AS line_cogs_cents
        FROM sales_rows sr
        JOIN LATERAL (
          SELECT
            m.cogs_item_id,
            cost_choice.cost_cents
          FROM public.cogs_pos_item_map m
          JOIN LATERAL (
            SELECT c.cost_cents
            FROM public.cogs_item_cost c
            WHERE c.cogs_item_id = m.cogs_item_id
              AND (c.store_id = sr.store_id OR c.store_id IS NULL)
              AND c.effective_start <= sr.business_date
              AND (c.effective_end IS NULL OR c.effective_end >= sr.business_date)
            ORDER BY
              CASE WHEN c.store_id = sr.store_id THEN 0 ELSE 1 END,
              c.effective_start DESC,
              c.id DESC
            LIMIT 1
          ) cost_choice ON true
          WHERE m.brand_key = $1
            AND m.source_system = $2
            AND m.status = 'approved'
            AND (m.store_id = sr.store_id OR m.store_id IS NULL)
            AND (
              (
                sr.item_id <> ''
                AND m.item_id = sr.item_id
                AND m.button_name_norm = sr.button_name_norm
              )
              OR (m.item_id IS NULL AND m.button_name_norm = sr.button_name_norm)
            )
          ORDER BY
            CASE
              WHEN
                sr.item_id <> ''
                AND m.item_id = sr.item_id
                AND m.button_name_norm = sr.button_name_norm
              THEN 0
              ELSE 1
            END,
            CASE WHEN m.store_id = sr.store_id THEN 0 ELSE 1 END,
            m.updated_at DESC,
            m.id DESC
          LIMIT 1
        ) resolved ON true
      ),
      aggregated_rows AS (
        SELECT
          rs.store_id,
          COALESCE(NULLIF(ltrim(rs.store_key, '0'), ''), '0')::int AS store_id_num,
          COALESCE(NULLIF(rs.display_name, ''), rs.store_key) AS store_name,
          rs.cogs_item_id,
          COALESCE(ci.canonical_name, CONCAT('COGS #', rs.cogs_item_id::text)) AS cogs_item_name,
          ci.category AS cogs_item_category,
          COALESCE(
            SUM(
              CASE
                WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0
                THEN rs.qty_sold
                ELSE 0
              END
            ),
            0
          )::bigint AS qty_sold,
          COALESCE(
            SUM(
              CASE
                WHEN rs.attributed_net_sales_cents > 0
                THEN rs.attributed_net_sales_cents
                ELSE 0
              END
            ),
            0
          )::bigint AS sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN rs.raw_net_sales_cents > 0 THEN rs.raw_net_sales_cents
                ELSE 0
              END
            ),
            0
          )::bigint AS raw_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN rs.attributed_net_sales_cents > 0
                THEN rs.attributed_net_sales_cents
                ELSE 0
              END
            ),
            0
          )::bigint AS attributed_net_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN rs.raw_net_sales_cents <= 0
                  AND rs.attributed_net_sales_cents > 0
                  AND rs.qty_sold > 0
                THEN rs.qty_sold
                ELSE 0
              END
            ),
            0
          )::bigint AS combo_qty_sold,
          COALESCE(
            SUM(
              CASE
                WHEN rs.raw_net_sales_cents <= 0
                  AND rs.attributed_net_sales_cents > 0
                THEN rs.attributed_net_sales_cents
                ELSE 0
              END
            ),
            0
          )::bigint AS combo_attributed_net_sales_cents,
          CASE
            WHEN COALESCE(
              SUM(
                CASE
                  WHEN rs.raw_net_sales_cents <= 0
                    AND rs.attributed_net_sales_cents > 0
                    AND rs.qty_sold > 0
                  THEN rs.qty_sold
                  ELSE 0
                END
              ),
              0
            ) = 0
            THEN NULL
            ELSE ROUND(
              SUM(
                CASE
                  WHEN rs.raw_net_sales_cents <= 0
                    AND rs.attributed_net_sales_cents > 0
                  THEN rs.attributed_net_sales_cents
                  ELSE 0
                END
              )::numeric
              / SUM(
                CASE
                  WHEN rs.raw_net_sales_cents <= 0
                    AND rs.attributed_net_sales_cents > 0
                    AND rs.qty_sold > 0
                  THEN rs.qty_sold
                  ELSE 0
                END
              )::numeric,
              2
            )::text
          END AS combo_avg_sales_cents,
          COALESCE(
            SUM(
              CASE
                WHEN rs.attributed_net_sales_cents > 0 THEN rs.line_cogs_cents
                ELSE 0
              END
            ),
            0
          )::bigint AS cogs_cents,
          CASE
            WHEN COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END), 0) = 0 THEN NULL
            ELSE ROUND(
              (
                SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
                / SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END)::numeric
              ) * 100,
              2
            )::text
          END AS food_cost_pct,
          CASE
            WHEN COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END), 0) = 0 THEN NULL
            ELSE ROUND(
              SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END)::numeric
              / SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END)::numeric,
              2
            )::text
          END AS avg_sales_cents,
          CASE
            WHEN COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END), 0) = 0 THEN NULL
            ELSE ROUND(
              SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
              / SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END)::numeric,
              2
            )::text
          END AS avg_cost_cents,
          (
            COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END), 0)
            - COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END), 0)
          )::bigint AS gross_margin_cents,
          CASE
            WHEN COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END), 0) = 0 THEN NULL
            ELSE ROUND(
              (
                (
                  SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END)::numeric
                  - SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
                )
                / SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END)::numeric
              ) * 100,
              2
            )::text
          END AS gross_margin_pct
        FROM resolved_sales rs
        LEFT JOIN public.cogs_item ci
          ON ci.id = rs.cogs_item_id AND ci.brand_key = $1
        GROUP BY
          rs.store_id,
          rs.store_key,
          rs.display_name,
          rs.cogs_item_id,
          ci.canonical_name,
          ci.category
        HAVING NOT (
          LOWER(TRIM(COALESCE(ci.category, ''))) IN (
            'lunch/dinner taco',
            'breakfast taco',
            'taco bowl',
            'taco bowls'
          )
          AND COALESCE(SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END), 0) > 0
          AND (
            SUM(CASE WHEN rs.attributed_net_sales_cents > 0 THEN rs.attributed_net_sales_cents ELSE 0 END)::numeric
            / NULLIF(
              SUM(CASE WHEN rs.attributed_net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END)::numeric,
              0
            )
          ) < 20
        )
      )
      SELECT
        ar.*,
        db_pricing.selling_price_cents AS db_selling_price_cents,
        db_pricing.cost_cents AS db_cost_cents
      FROM aggregated_rows ar
      LEFT JOIN LATERAL (
        SELECT
          c.cost_cents,
          NULLIF(
            substring(
              COALESCE(c.notes, '')
              FROM 'menuItemPriceCents=([0-9]+|null)'
            ),
            'null'
          )::bigint AS selling_price_cents
        FROM public.cogs_item_cost c
        WHERE c.cogs_item_id = ar.cogs_item_id
          AND (c.store_id = ar.store_id OR c.store_id IS NULL)
          AND c.effective_start <= $5::date
          AND (c.effective_end IS NULL OR c.effective_end >= $5::date)
        ORDER BY
          CASE WHEN c.store_id = ar.store_id THEN 0 ELSE 1 END,
          c.effective_start DESC,
          c.id DESC
        LIMIT 1
      ) db_pricing ON true
      ORDER BY ar.sales_cents DESC, ar.qty_sold DESC, ar.cogs_item_name ASC
    `,
    params,
  );

  return rows.map((row) => ({
    ...row,
    store_id: Number(row.store_id),
    store_id_num: Number(row.store_id_num),
    cogs_item_id: Number(row.cogs_item_id),
    qty_sold: Number(row.qty_sold),
    sales_cents: Number(row.sales_cents),
    raw_net_sales_cents: Number(row.raw_net_sales_cents),
    attributed_net_sales_cents: Number(row.attributed_net_sales_cents),
    combo_qty_sold: Number(row.combo_qty_sold),
    combo_attributed_net_sales_cents: Number(
      row.combo_attributed_net_sales_cents,
    ),
    cogs_cents: Number(row.cogs_cents),
    gross_margin_cents: Number(row.gross_margin_cents),
    db_selling_price_cents:
      row.db_selling_price_cents === null ||
      row.db_selling_price_cents === undefined
        ? null
        : Number(row.db_selling_price_cents),
    db_cost_cents:
      row.db_cost_cents === null || row.db_cost_cents === undefined
        ? null
        : Number(row.db_cost_cents),
  }));
}

export async function getCogsItemMetricSummary(input: {
  brandKey: string;
  mappingSourceSystem: string;
  salesSourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
  cogsItemId: number;
}): Promise<DbCogsItemMetricSummaryRow> {
  if (input.storeIdNums.length === 0) {
    return {
      cogs_item_id: input.cogsItemId,
      qty_sold: 0,
      sales_cents: 0,
      cogs_cents: 0,
      food_cost_pct: null,
      avg_sales_cents: null,
      avg_cost_cents: null,
      gross_margin_cents: 0,
      gross_margin_pct: null,
    };
  }

  const { rows } = await pool.query<DbCogsItemMetricSummaryRow>(
    `
      WITH sales_rows AS (
        SELECT
          s.store_id,
          s.business_date,
          COALESCE(s.item_id, '') AS item_id,
          s.button_name_norm,
          s.qty_sold,
          s.net_sales_cents
        FROM serving.fact_store_day_item_sales s
        JOIN public.stores st
          ON st.id = s.store_id
        WHERE s.brand_key = $1
          AND s.source_system = $3
          AND s.business_date BETWEEN $4::date AND $5::date
          AND st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = ANY($6::int[])
      ),
      resolved_sales AS (
        SELECT
          resolved.cogs_item_id,
          sr.qty_sold,
          sr.net_sales_cents,
          (sr.qty_sold * resolved.cost_cents)::bigint AS line_cogs_cents
        FROM sales_rows sr
        JOIN LATERAL (
          SELECT
            m.cogs_item_id,
            cost_choice.cost_cents
          FROM public.cogs_pos_item_map m
          JOIN LATERAL (
            SELECT c.cost_cents
            FROM public.cogs_item_cost c
            WHERE c.cogs_item_id = m.cogs_item_id
              AND (c.store_id = sr.store_id OR c.store_id IS NULL)
              AND c.effective_start <= sr.business_date
              AND (c.effective_end IS NULL OR c.effective_end >= sr.business_date)
            ORDER BY
              CASE WHEN c.store_id = sr.store_id THEN 0 ELSE 1 END,
              c.effective_start DESC,
              c.id DESC
            LIMIT 1
          ) cost_choice ON true
          WHERE m.brand_key = $1
            AND m.source_system = $2
            AND m.status = 'approved'
            AND (m.store_id = sr.store_id OR m.store_id IS NULL)
            AND (
              (
                sr.item_id <> ''
                AND m.item_id = sr.item_id
                AND m.button_name_norm = sr.button_name_norm
              )
              OR (m.item_id IS NULL AND m.button_name_norm = sr.button_name_norm)
            )
          ORDER BY
            CASE
              WHEN
                sr.item_id <> ''
                AND m.item_id = sr.item_id
                AND m.button_name_norm = sr.button_name_norm
              THEN 0
              ELSE 1
            END,
            CASE WHEN m.store_id = sr.store_id THEN 0 ELSE 1 END,
            m.updated_at DESC,
            m.id DESC
          LIMIT 1
        ) resolved ON true
      )
      SELECT
        $7::bigint AS cogs_item_id,
        COALESCE(
          SUM(
            CASE
              WHEN rs.net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold
              ELSE 0
            END
          ),
          0
        )::bigint AS qty_sold,
        COALESCE(
          SUM(
            CASE
              WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents
              ELSE 0
            END
          ),
          0
        )::bigint AS sales_cents,
        COALESCE(
          SUM(
            CASE
              WHEN rs.net_sales_cents > 0 THEN rs.line_cogs_cents
              ELSE 0
            END
          ),
          0
        )::bigint AS cogs_cents,
        CASE
          WHEN COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END), 0) = 0 THEN NULL
          ELSE ROUND(
            (
              SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
              / SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END)::numeric
            ) * 100,
            2
          )::text
        END AS food_cost_pct,
        CASE
          WHEN COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END), 0) = 0 THEN NULL
          ELSE ROUND(
            SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END)::numeric
            / SUM(CASE WHEN rs.net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END)::numeric,
            2
          )::text
        END AS avg_sales_cents,
        CASE
          WHEN COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END), 0) = 0 THEN NULL
          ELSE ROUND(
            SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
            / SUM(CASE WHEN rs.net_sales_cents > 0 AND rs.qty_sold > 0 THEN rs.qty_sold ELSE 0 END)::numeric,
            2
          )::text
        END AS avg_cost_cents,
        (
          COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END), 0)
          - COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END), 0)
        )::bigint AS gross_margin_cents,
        CASE
          WHEN COALESCE(SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END), 0) = 0 THEN NULL
          ELSE ROUND(
            (
              (
                SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END)::numeric
                - SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.line_cogs_cents ELSE 0 END)::numeric
              )
              / SUM(CASE WHEN rs.net_sales_cents > 0 THEN rs.net_sales_cents ELSE 0 END)::numeric
            ) * 100,
            2
          )::text
        END AS gross_margin_pct
      FROM resolved_sales rs
      WHERE rs.cogs_item_id = $7::bigint
    `,
    [
      input.brandKey,
      input.mappingSourceSystem,
      input.salesSourceSystem,
      input.startDate,
      input.endDate,
      input.storeIdNums,
      input.cogsItemId,
    ],
  );

  const summary = rows[0];
  if (!summary) {
    return {
      cogs_item_id: input.cogsItemId,
      qty_sold: 0,
      sales_cents: 0,
      cogs_cents: 0,
      food_cost_pct: null,
      avg_sales_cents: null,
      avg_cost_cents: null,
      gross_margin_cents: 0,
      gross_margin_pct: null,
    };
  }

  return {
    ...summary,
    cogs_item_id: Number(summary.cogs_item_id),
    qty_sold: Number(summary.qty_sold),
    sales_cents: Number(summary.sales_cents),
    cogs_cents: Number(summary.cogs_cents),
    gross_margin_cents: Number(summary.gross_margin_cents),
  };
}

export async function getCogsItemDbPricing(input: {
  brandKey: string;
  cogsItemId: number;
  asOfDate: string;
  preferredStoreIdNum: number | null;
}): Promise<DbCogsItemDbPricingRow | null> {
  const { rows } = await pool.query<DbCogsItemDbPricingRow>(
    `
      WITH preferred_store AS (
        SELECT s.id AS store_id
        FROM public.stores s
        WHERE $4::int IS NOT NULL
          AND s.brand_key = $1
          AND s.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = $4::int
        LIMIT 1
      )
      SELECT
        c.cost_cents,
        NULLIF(
          substring(
            COALESCE(c.notes, '')
            FROM 'menuItemPriceCents=([0-9]+|null)'
          ),
          'null'
        )::bigint AS selling_price_cents
      FROM public.cogs_item_cost c
      LEFT JOIN preferred_store ps ON true
      WHERE c.cogs_item_id = $2
        AND (
          (
            ps.store_id IS NOT NULL
            AND (c.store_id = ps.store_id OR c.store_id IS NULL)
          )
          OR (ps.store_id IS NULL AND c.store_id IS NULL)
        )
        AND c.effective_start <= $3::date
        AND (c.effective_end IS NULL OR c.effective_end >= $3::date)
      ORDER BY
        CASE
          WHEN ps.store_id IS NOT NULL AND c.store_id = ps.store_id THEN 0
          ELSE 1
        END,
        c.effective_start DESC,
        c.id DESC
      LIMIT 1
    `,
    [
      input.brandKey,
      input.cogsItemId,
      input.asOfDate,
      input.preferredStoreIdNum,
    ],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    cost_cents:
      row.cost_cents === null || row.cost_cents === undefined
        ? null
        : Number(row.cost_cents),
    selling_price_cents:
      row.selling_price_cents === null || row.selling_price_cents === undefined
        ? null
        : Number(row.selling_price_cents),
  };
}

export async function upsertFactStoreDayItemSales(input: {
  brandKey: string;
  sourceSystem: string;
  rows: Array<{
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
  }>;
}): Promise<number> {
  if (input.rows.length === 0) return 0;
  await ensureFactStoreDayItemSalesSchema();

  const payload = JSON.stringify(
    input.rows.map((row) => ({
      store_id: row.storeId,
      business_date: row.businessDate,
      item_id: row.itemId,
      button_name_norm: row.buttonNameNorm,
      qty_sold: row.qtySold,
      raw_net_sales_cents: row.rawNetSalesCents,
      attributed_net_sales_cents: row.attributedNetSalesCents,
      net_sales_cents: row.netSalesCents,
      is_combo_child: row.isComboChild,
      is_combo_parent: row.isComboParent,
    })),
  );

  const { rowCount } = await pool.query(
    `
      WITH src AS (
        SELECT *
        FROM jsonb_to_recordset($3::jsonb) AS x(
          store_id bigint,
          business_date date,
          item_id text,
          button_name_norm text,
          qty_sold bigint,
          raw_net_sales_cents bigint,
          attributed_net_sales_cents bigint,
          net_sales_cents bigint,
          is_combo_child boolean,
          is_combo_parent boolean
        )
      )
      INSERT INTO serving.fact_store_day_item_sales (
        brand_key,
        source_system,
        store_id,
        business_date,
        item_id,
        button_name_norm,
        qty_sold,
        net_sales_cents,
        raw_net_sales_cents,
        attributed_net_sales_cents,
        is_combo_child,
        is_combo_parent,
        loaded_at
      )
      SELECT
        $1,
        $2,
        src.store_id,
        src.business_date,
        COALESCE(src.item_id, ''),
        src.button_name_norm,
        src.qty_sold,
        COALESCE(src.attributed_net_sales_cents, src.net_sales_cents, 0),
        COALESCE(src.raw_net_sales_cents, src.net_sales_cents, 0),
        COALESCE(src.attributed_net_sales_cents, src.net_sales_cents, 0),
        COALESCE(src.is_combo_child, false),
        COALESCE(src.is_combo_parent, false),
        now()
      FROM src
      ON CONFLICT (
        brand_key,
        source_system,
        store_id,
        business_date,
        item_id,
        button_name_norm
      )
      DO UPDATE SET
        qty_sold = EXCLUDED.qty_sold,
        net_sales_cents = EXCLUDED.net_sales_cents,
        raw_net_sales_cents = EXCLUDED.raw_net_sales_cents,
        attributed_net_sales_cents = EXCLUDED.attributed_net_sales_cents,
        is_combo_child = EXCLUDED.is_combo_child,
        is_combo_parent = EXCLUDED.is_combo_parent,
        loaded_at = now()
    `,
    [input.brandKey, input.sourceSystem, payload],
  );

  return rowCount ?? 0;
}

export async function pruneStaleFactStoreDayItemSales(input: {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  loadedBefore: Date;
}): Promise<number> {
  await ensureFactStoreDayItemSalesSchema();
  const { rowCount } = await pool.query(
    `
      DELETE FROM serving.fact_store_day_item_sales
      WHERE brand_key = $1
        AND source_system = $2
        AND business_date BETWEEN $3::date AND $4::date
        AND loaded_at < $5
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.startDate,
      input.endDate,
      input.loadedBefore,
    ],
  );
  return rowCount ?? 0;
}

export async function rebuildFactStoreDayItemCogs(input: {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
}): Promise<{ deletedRows: number; upsertedRows: number }> {
  return withClient(async (client) => {
    await client.query("BEGIN");

    try {
      const deleted = await client.query(
        `
          DELETE FROM serving.fact_store_day_item_cogs
          WHERE brand_key = $1
            AND source_system = $2
            AND business_date BETWEEN $3::date AND $4::date
        `,
        [input.brandKey, input.sourceSystem, input.startDate, input.endDate],
      );

      const inserted = await client.query(
        `
          INSERT INTO serving.fact_store_day_item_cogs (
            brand_key,
            source_system,
            store_id,
            business_date,
            cogs_item_id,
            qty_sold,
            cogs_cents,
            sales_cents,
            food_cost_pct,
            loaded_at
          )
          SELECT
            s.brand_key,
            s.source_system,
            s.store_id,
            s.business_date,
            resolved.cogs_item_id,
            SUM(s.qty_sold)::bigint AS qty_sold,
            SUM((s.qty_sold * resolved.cost_cents)::bigint)::bigint AS cogs_cents,
            SUM(s.net_sales_cents)::bigint AS sales_cents,
            CASE
              WHEN SUM(s.net_sales_cents) = 0 THEN NULL
              ELSE ROUND(
                (SUM((s.qty_sold * resolved.cost_cents)::bigint)::numeric
                / SUM(s.net_sales_cents)::numeric) * 100,
                4
              )
            END AS food_cost_pct,
            now()
          FROM serving.fact_store_day_item_sales s
          JOIN LATERAL (
            SELECT
              m.cogs_item_id,
              cost_choice.cost_cents
            FROM public.cogs_pos_item_map m
            JOIN LATERAL (
              SELECT c.cost_cents
              FROM public.cogs_item_cost c
              WHERE c.cogs_item_id = m.cogs_item_id
                AND (c.store_id = s.store_id OR c.store_id IS NULL)
                AND c.effective_start <= s.business_date
                AND (c.effective_end IS NULL OR c.effective_end >= s.business_date)
              ORDER BY
                CASE WHEN c.store_id = s.store_id THEN 0 ELSE 1 END,
                c.effective_start DESC,
                c.id DESC
              LIMIT 1
            ) cost_choice ON true
            WHERE m.brand_key = s.brand_key
              AND m.source_system = s.source_system
              AND m.status = 'approved'
              AND (m.store_id = s.store_id OR m.store_id IS NULL)
              AND (
                (
                  s.item_id <> ''
                  AND m.item_id = s.item_id
                  AND m.button_name_norm = s.button_name_norm
                )
                OR (m.item_id IS NULL AND m.button_name_norm = s.button_name_norm)
              )
            ORDER BY
              CASE
                WHEN
                  s.item_id <> ''
                  AND m.item_id = s.item_id
                  AND m.button_name_norm = s.button_name_norm
                THEN 0
                ELSE 1
              END,
              CASE WHEN m.store_id = s.store_id THEN 0 ELSE 1 END,
              m.updated_at DESC,
              m.id DESC
            LIMIT 1
          ) resolved ON true
          WHERE s.brand_key = $1
            AND s.source_system = $2
            AND s.business_date BETWEEN $3::date AND $4::date
          GROUP BY
            s.brand_key,
            s.source_system,
            s.store_id,
            s.business_date,
            resolved.cogs_item_id
        `,
        [input.brandKey, input.sourceSystem, input.startDate, input.endDate],
      );

      await client.query("COMMIT");
      return {
        deletedRows: deleted.rowCount ?? 0,
        upsertedRows: inserted.rowCount ?? 0,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
