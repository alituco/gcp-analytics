import "dotenv/config";

import fs from "node:fs";
import path from "node:path";

import type { PoolClient } from "pg";

import { pool } from "../config/db";
import {
  normalizeButtonName,
  normalizeItemId,
} from "../repositories/cogs.repo";

const BRAND_KEY = process.env.COGS_BRAND_KEY ?? "rusty_taco";
const SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest_v2";
const CATALOG_VERSION = (process.env.COGS_CATALOG_VERSION ?? "v2")
  .trim()
  .toLowerCase();
const DEFAULT_EFFECTIVE_START =
  process.env.COGS_SEED_EFFECTIVE_START ?? "2026-02-01";

const DEFAULT_MAPPING_RELATIVE_PATH =
  "scratch/cogs/rusty/confirmed_mappinga/menu_item_response_536_mapped_to_buttonname_review_yes.csv";
const DEFAULT_CATALOG_RELATIVE_PATH =
  "scratch/cogs/rusty/menu_item_response_536_items.csv";
const COST_SOURCE = "menu_item_response_536_csv";
const ALLOW_MULTI_ITEM_IDS = ["1", "true", "yes", "y"].includes(
  String(process.env.COGS_SEED_ALLOW_MULTI_ITEM_IDS ?? "")
    .trim()
    .toLowerCase(),
);

type CsvRow = Record<string, string>;

type CatalogItem = {
  menuItemId: string;
  menuItemName: string;
  menuItemCategoryId: string | null;
  menuItemPriceCents: number | null;
  costCents: number | null;
};

type MappingInput = {
  menuItemId: string;
  menuItemName: string;
  menuItemCategoryId: string | null;
  candidateButtonName: string;
  candidateItemIds: string[];
};

type UpsertCostResult = "inserted" | "updated";

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function parseMoneyToCents(raw: string | undefined): number | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function parseCsv(content: string): string[][] {
  const cleaned = content.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }

    if (ch === ",") {
      row.push(cell);
      cell = "";
      continue;
    }

    if (ch === "\n") {
      row.push(cell);
      cell = "";
      if (row.some((field) => field.trim().length > 0)) rows.push(row);
      row = [];
      continue;
    }

    if (ch === "\r") continue;

    cell += ch;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((field) => field.trim().length > 0)) rows.push(row);
  }

  return rows;
}

function rowsToObjects(rows: string[][]): CsvRow[] {
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const out: CsvRow[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const obj: CsvRow = {};
    for (let j = 0; j < headers.length; j += 1) {
      const key = headers[j];
      obj[key] = (row[j] ?? "").trim();
    }
    out.push(obj);
  }

  return out;
}

function readCsvFile(filePath: string): CsvRow[] {
  const content = fs.readFileSync(filePath, "utf8");
  const rows = parseCsv(content);
  return rowsToObjects(rows);
}

function resolvePath(
  inputPath: string | undefined,
  fallbackRelative: string,
): string {
  if (inputPath && inputPath.trim().length > 0) {
    return path.resolve(process.cwd(), inputPath);
  }

  const cwdCandidate = path.resolve(process.cwd(), fallbackRelative);
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;

  const parentCandidate = path.resolve(process.cwd(), "..", fallbackRelative);
  if (fs.existsSync(parentCandidate)) return parentCandidate;

  return cwdCandidate;
}

function splitCandidateItemIds(raw: string): string[] {
  const parts = raw
    .split(";")
    .map((value) => normalizeItemId(value))
    .filter((value): value is string => value !== null);

  return [...new Set(parts)];
}

function normalizeNullableText(value: string | undefined): string | null {
  const v = String(value ?? "").trim();
  return v.length > 0 ? v : null;
}

function toStoredCanonicalName(
  canonicalName: string,
  catalogVersion: string,
): string {
  const normalized = canonicalName.trim();
  const version = catalogVersion.trim().toLowerCase();
  if (!version || version === "v1") return normalized;
  const withoutPrefix = normalized.replace(/^v\d+::/i, "");
  return `${version}::${withoutPrefix}`;
}

async function ensureCogsItemCatalogSchema(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE public.cogs_item
    ADD COLUMN IF NOT EXISTS catalog_version text
  `);

  await client.query(`
    UPDATE public.cogs_item
    SET catalog_version = 'v2'
    WHERE catalog_version IS NULL
      OR btrim(catalog_version) = ''
  `);

  await client.query(`
    ALTER TABLE public.cogs_item
    ALTER COLUMN catalog_version SET DEFAULT 'v2'
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS cogs_item_brand_catalog_lookup_idx
      ON public.cogs_item (brand_key, catalog_version, canonical_name)
  `);
}

function buildCatalogMap(rows: CsvRow[]): Map<string, CatalogItem> {
  const map = new Map<string, CatalogItem>();

  for (const row of rows) {
    const menuItemId = normalizeItemId(row.menuItemId);
    if (!menuItemId) continue;

    const menuItemName = String(row.menuItemName ?? "").trim();
    if (!menuItemName) continue;

    map.set(menuItemId, {
      menuItemId,
      menuItemName,
      menuItemCategoryId: normalizeNullableText(row.menuItemCategoryID),
      menuItemPriceCents: parseMoneyToCents(row.menuItemPrice),
      costCents: parseMoneyToCents(row.cost),
    });
  }

  return map;
}

function buildConfirmedMappings(rows: CsvRow[]): MappingInput[] {
  const out: MappingInput[] = [];

  for (const row of rows) {
    const review = String(row.review ?? "")
      .trim()
      .toLowerCase();
    if (review !== "y" && review !== "yes" && review !== "true") continue;

    const menuItemId = normalizeItemId(row.menuItemId);
    const candidateButtonName = String(row.candidate_button_name ?? "").trim();
    if (!menuItemId || !candidateButtonName) continue;

    const menuItemName = String(row.menuItemName ?? "").trim();
    if (!menuItemName) continue;

    out.push({
      menuItemId,
      menuItemName,
      menuItemCategoryId: normalizeNullableText(row.menuItemCategoryID),
      candidateButtonName,
      candidateItemIds: splitCandidateItemIds(
        String(row.candidate_item_ids ?? ""),
      ),
    });
  }

  return out;
}

async function upsertCogsItem(
  client: PoolClient,
  input: {
    brandKey: string;
    catalogVersion: string;
    canonicalName: string;
    category: string | null;
  },
): Promise<number> {
  const found = await client.query<{ id: number }>(
    `
      SELECT id
      FROM public.cogs_item
      WHERE brand_key = $1
        AND COALESCE(NULLIF(catalog_version, ''), 'v2') = $2
        AND canonical_name = $3
      LIMIT 1
    `,
    [input.brandKey, input.catalogVersion, input.canonicalName],
  );

  const existingId = found.rows[0]?.id;
  if (existingId) {
    await client.query(
      `
        UPDATE public.cogs_item
        SET
          category = COALESCE($2, category),
          catalog_version = $3,
          is_active = true,
          updated_at = now()
        WHERE id = $1
      `,
      [existingId, input.category, input.catalogVersion],
    );
    return Number(existingId);
  }

  const inserted = await client.query<{ id: number }>(
    `
      INSERT INTO public.cogs_item (
        brand_key,
        catalog_version,
        canonical_name,
        category,
        uom,
        is_active,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, NULL, true, now(), now())
      RETURNING id
    `,
    [input.brandKey, input.catalogVersion, input.canonicalName, input.category],
  );

  return Number(inserted.rows[0].id);
}

function ymdAddDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

async function upsertBrandDefaultCost(
  client: PoolClient,
  input: {
    cogsItemId: number;
    costCents: number;
    effectiveStart: string;
    notes: string;
  },
): Promise<UpsertCostResult> {
  const sameStart = await client.query<{ id: number }>(
    `
      SELECT id
      FROM public.cogs_item_cost
      WHERE cogs_item_id = $1
        AND store_id IS NULL
        AND effective_start = $2::date
      LIMIT 1
    `,
    [input.cogsItemId, input.effectiveStart],
  );

  if (sameStart.rows[0]?.id) {
    await client.query(
      `
        UPDATE public.cogs_item_cost
        SET
          cost_cents = $2,
          source = $3,
          notes = $4
        WHERE id = $1
      `,
      [sameStart.rows[0].id, input.costCents, COST_SOURCE, input.notes],
    );
    return "updated";
  }

  const activeWindow = await client.query<{
    id: number;
    effective_start: string;
  }>(
    `
      SELECT id, effective_start::text
      FROM public.cogs_item_cost
      WHERE cogs_item_id = $1
        AND store_id IS NULL
        AND effective_start <= $2::date
        AND (effective_end IS NULL OR effective_end >= $2::date)
      ORDER BY effective_start DESC, id DESC
      LIMIT 1
    `,
    [input.cogsItemId, input.effectiveStart],
  );

  if (activeWindow.rows[0]?.id) {
    await client.query(
      `
        UPDATE public.cogs_item_cost
        SET effective_end = ($2::date - INTERVAL '1 day')::date
        WHERE id = $1
      `,
      [activeWindow.rows[0].id, input.effectiveStart],
    );
  }

  const nextWindow = await client.query<{ effective_start: string }>(
    `
      SELECT effective_start::text
      FROM public.cogs_item_cost
      WHERE cogs_item_id = $1
        AND store_id IS NULL
        AND effective_start > $2::date
      ORDER BY effective_start ASC
      LIMIT 1
    `,
    [input.cogsItemId, input.effectiveStart],
  );

  const nextStart = nextWindow.rows[0]?.effective_start;
  const effectiveEnd = nextStart ? ymdAddDays(nextStart, -1) : null;

  await client.query(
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
      VALUES ($1, NULL, $2, $3::date, $4::date, $5, $6, NULL, now())
    `,
    [
      input.cogsItemId,
      input.costCents,
      input.effectiveStart,
      effectiveEnd,
      COST_SOURCE,
      input.notes,
    ],
  );

  return "inserted";
}

async function upsertApprovedMappingByItemId(
  client: PoolClient,
  input: {
    brandKey: string;
    sourceSystem: string;
    itemId: string;
    buttonName: string;
    buttonNameNorm: string;
    cogsItemId: number;
  },
): Promise<"inserted" | "updated"> {
  const updated = await client.query(
    `
      UPDATE public.cogs_pos_item_map
      SET
        button_name = $4,
        button_name_norm = $5,
        cogs_item_id = $6,
        status = 'approved',
        confidence = NULL,
        reviewed_by = NULL,
        reviewed_at = now(),
        updated_at = now()
      WHERE brand_key = $1
        AND source_system = $2
        AND store_id IS NULL
        AND item_id = $3
        AND button_name_norm = $5
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.itemId,
      input.buttonName,
      input.buttonNameNorm,
      input.cogsItemId,
    ],
  );

  if ((updated.rowCount ?? 0) > 0) return "updated";

  await client.query(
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
        $1, $2, NULL, $3, $4, $5, $6,
        'approved', NULL, NULL, NULL, NULL, now(), now(), now()
      )
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.itemId,
      input.buttonName,
      input.buttonNameNorm,
      input.cogsItemId,
    ],
  );

  return "inserted";
}

async function upsertApprovedMappingByButtonName(
  client: PoolClient,
  input: {
    brandKey: string;
    sourceSystem: string;
    buttonName: string;
    buttonNameNorm: string;
    cogsItemId: number;
  },
): Promise<"inserted" | "updated"> {
  const updated = await client.query(
    `
      UPDATE public.cogs_pos_item_map
      SET
        button_name = $4,
        cogs_item_id = $5,
        status = 'approved',
        confidence = NULL,
        reviewed_by = NULL,
        reviewed_at = now(),
        updated_at = now()
      WHERE brand_key = $1
        AND source_system = $2
        AND store_id IS NULL
        AND item_id IS NULL
        AND button_name_norm = $3
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.buttonNameNorm,
      input.buttonName,
      input.cogsItemId,
    ],
  );

  if ((updated.rowCount ?? 0) > 0) return "updated";

  await client.query(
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
        $1, $2, NULL, NULL, $3, $4, $5,
        'approved', NULL, NULL, NULL, NULL, now(), now(), now()
      )
    `,
    [
      input.brandKey,
      input.sourceSystem,
      input.buttonName,
      input.buttonNameNorm,
      input.cogsItemId,
    ],
  );

  return "inserted";
}

type SeedCounters = {
  cogsItemsInsertedOrUpdated: number;
  costsInserted: number;
  costsUpdated: number;
  mappingsInserted: number;
  mappingsUpdated: number;
  fallbackMappingsInserted: number;
  fallbackMappingsUpdated: number;
  skippedWithoutCost: number;
  skippedMultiItemRows: number;
};

async function main() {
  const effectiveStart = (process.argv[2] ?? DEFAULT_EFFECTIVE_START).trim();
  if (!isYmd(effectiveStart)) {
    throw new Error(
      "Usage: npm run cogs:seed-confirmed-mapping -- YYYY-MM-DD [mappingCsvPath] [catalogCsvPath]",
    );
  }

  const mappingPath = resolvePath(
    process.argv[3],
    DEFAULT_MAPPING_RELATIVE_PATH,
  );
  const catalogPath = resolvePath(
    process.argv[4],
    DEFAULT_CATALOG_RELATIVE_PATH,
  );

  if (!fs.existsSync(mappingPath)) {
    throw new Error(`Mapping CSV not found: ${mappingPath}`);
  }
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`Catalog CSV not found: ${catalogPath}`);
  }

  console.log(
    `[cogs:seed-confirmed-mapping] start brand=${BRAND_KEY} source=${SOURCE_SYSTEM} catalog_version=${CATALOG_VERSION} effective_start=${effectiveStart}`,
  );
  console.log(`[cogs:seed-confirmed-mapping] mapping_csv=${mappingPath}`);
  console.log(`[cogs:seed-confirmed-mapping] catalog_csv=${catalogPath}`);
  console.log(
    `[cogs:seed-confirmed-mapping] allow_multi_item_ids=${ALLOW_MULTI_ITEM_IDS}`,
  );

  const mappingRows = buildConfirmedMappings(readCsvFile(mappingPath));
  const catalogByMenuItemId = buildCatalogMap(readCsvFile(catalogPath));

  const menuItemToCogsItemId = new Map<string, number>();
  const counters: SeedCounters = {
    cogsItemsInsertedOrUpdated: 0,
    costsInserted: 0,
    costsUpdated: 0,
    mappingsInserted: 0,
    mappingsUpdated: 0,
    fallbackMappingsInserted: 0,
    fallbackMappingsUpdated: 0,
    skippedWithoutCost: 0,
    skippedMultiItemRows: 0,
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await ensureCogsItemCatalogSchema(client);

    for (const row of mappingRows) {
      const catalog = catalogByMenuItemId.get(row.menuItemId);
      const canonicalName =
        normalizeItemId(catalog?.menuItemName) ??
        normalizeItemId(row.menuItemName);
      if (!canonicalName) continue;
      const storedCanonicalName = toStoredCanonicalName(
        canonicalName,
        CATALOG_VERSION,
      );

      const category = catalog?.menuItemCategoryId ?? row.menuItemCategoryId;
      let cogsItemId = menuItemToCogsItemId.get(row.menuItemId);
      if (!cogsItemId) {
        cogsItemId = await upsertCogsItem(client, {
          brandKey: BRAND_KEY,
          catalogVersion: CATALOG_VERSION,
          canonicalName: storedCanonicalName,
          category,
        });
        menuItemToCogsItemId.set(row.menuItemId, cogsItemId);
        counters.cogsItemsInsertedOrUpdated += 1;

        if (catalog?.costCents !== null && catalog?.costCents !== undefined) {
          const priceText =
            catalog.menuItemPriceCents === null
              ? "null"
              : String(catalog.menuItemPriceCents);
          const notes = `menuItemId=${row.menuItemId};menuItemPriceCents=${priceText}`;
          const costResult = await upsertBrandDefaultCost(client, {
            cogsItemId,
            costCents: catalog.costCents,
            effectiveStart,
            notes,
          });
          if (costResult === "inserted") counters.costsInserted += 1;
          if (costResult === "updated") counters.costsUpdated += 1;
        } else {
          counters.skippedWithoutCost += 1;
        }
      }

      const buttonNameNorm = normalizeButtonName(row.candidateButtonName);
      if (!ALLOW_MULTI_ITEM_IDS && row.candidateItemIds.length > 1) {
        counters.skippedMultiItemRows += 1;
        console.warn(
          `[cogs:seed-confirmed-mapping] skip multi-item row menuItemId=${row.menuItemId} button=${row.candidateButtonName} candidate_item_ids=${row.candidateItemIds.join(
            ";",
          )}`,
        );
        continue;
      }

      if (row.candidateItemIds.length === 0) {
        const result = await upsertApprovedMappingByButtonName(client, {
          brandKey: BRAND_KEY,
          sourceSystem: SOURCE_SYSTEM,
          buttonName: row.candidateButtonName,
          buttonNameNorm,
          cogsItemId,
        });
        if (result === "inserted") counters.fallbackMappingsInserted += 1;
        if (result === "updated") counters.fallbackMappingsUpdated += 1;
        continue;
      }

      for (const itemId of row.candidateItemIds) {
        const result = await upsertApprovedMappingByItemId(client, {
          brandKey: BRAND_KEY,
          sourceSystem: SOURCE_SYSTEM,
          itemId,
          buttonName: row.candidateButtonName,
          buttonNameNorm,
          cogsItemId,
        });
        if (result === "inserted") counters.mappingsInserted += 1;
        if (result === "updated") counters.mappingsUpdated += 1;
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  console.log(
    `[cogs:seed-confirmed-mapping] done confirmed_rows=${mappingRows.length} unique_menu_items=${menuItemToCogsItemId.size}`,
  );
  console.log(
    `[cogs:seed-confirmed-mapping] cogs_items=${counters.cogsItemsInsertedOrUpdated} costs_inserted=${counters.costsInserted} costs_updated=${counters.costsUpdated} skipped_without_cost=${counters.skippedWithoutCost}`,
  );
  console.log(
    `[cogs:seed-confirmed-mapping] mappings_inserted=${counters.mappingsInserted} mappings_updated=${counters.mappingsUpdated} fallback_inserted=${counters.fallbackMappingsInserted} fallback_updated=${counters.fallbackMappingsUpdated} skipped_multi_item_rows=${counters.skippedMultiItemRows}`,
  );
}

main()
  .catch((error) => {
    console.error("[cogs:seed-confirmed-mapping] failed", error);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
