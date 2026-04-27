import "dotenv/config";

import fs from "node:fs";
import path from "node:path";

import type { PoolClient } from "pg";

import { pool } from "../config/db";

const BRAND_KEY = process.env.COGS_BRAND_KEY ?? "rusty_taco";
const CATALOG_VERSION = (process.env.COGS_CATALOG_VERSION ?? "v2")
  .trim()
  .toLowerCase();
const COST_SOURCE = process.env.COGS_CATALOG_SOURCE ?? "new_rusty_csv_v2";
const DEFAULT_EFFECTIVE_START =
  process.env.COGS_CATALOG_EFFECTIVE_START ?? "2026-04-01";
const DEFAULT_CATALOG_RELATIVE_PATH =
  "scratch/cogs/rusty/new_maps/new_rusty.csv";

type CsvCatalogRow = {
  menuGroup: string | null;
  category: string | null;
  canonicalName: string;
  menuPriceCents: number | null;
  costCents: number | null;
  mappedFlag: string | null;
};

type UpsertCostResult = "inserted" | "updated";
type UpsertItemResult = {
  id: number;
  action: "inserted" | "updated";
};

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function parseMoneyToCents(raw: string | undefined): number | null {
  const value = String(raw ?? "")
    .replace(/\$/g, "")
    .replace(/,/g, "")
    .trim();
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

function normalizeText(value: string | undefined): string | null {
  const normalized = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

function toStoredCanonicalName(
  canonicalName: string,
  catalogVersion: string,
): string {
  const normalized = normalizeText(canonicalName) ?? canonicalName;
  const version = catalogVersion.trim().toLowerCase();
  if (!version || version === "v1") return normalized;
  const withoutPrefix = normalized.replace(/^v\d+::/i, "");
  return `${version}::${withoutPrefix}`;
}

function findHeaderIndex(rows: string[][]): number {
  for (let i = 0; i < rows.length; i += 1) {
    const normalized = rows[i].map((cell) => cell.trim().toLowerCase());
    if (
      normalized.includes("menu group") &&
      normalized.includes("category") &&
      normalized.includes("name") &&
      normalized.includes("menu price") &&
      normalized.includes("cost/item")
    ) {
      return i;
    }
  }
  return -1;
}

function parseCatalogRows(rows: string[][]): CsvCatalogRow[] {
  const headerIdx = findHeaderIndex(rows);
  if (headerIdx === -1) {
    throw new Error(
      "CSV header not found. Expected columns: Menu Group, Category, Name, Menu Price, Cost/Item",
    );
  }

  const header = rows[headerIdx].map((cell) => cell.trim().toLowerCase());
  const idxMenuGroup = header.indexOf("menu group");
  const idxCategory = header.indexOf("category");
  const idxName = header.indexOf("name");
  const idxMenuPrice = header.indexOf("menu price");
  const idxCost = header.indexOf("cost/item");
  const idxMapped = header.indexOf("mapped?");

  if (
    idxMenuGroup === -1 ||
    idxCategory === -1 ||
    idxName === -1 ||
    idxMenuPrice === -1 ||
    idxCost === -1
  ) {
    throw new Error("CSV header is missing one or more required columns");
  }

  const out: CsvCatalogRow[] = [];
  let currentParent: string | null = null;

  for (let i = headerIdx + 1; i < rows.length; i += 1) {
    const rawRow = rows[i];
    const rawName = String(rawRow[idxName] ?? "");
    const trimmedName = normalizeText(rawName);
    if (!trimmedName) continue;

    const indent = rawName.match(/^\s*/)?.[0]?.length ?? 0;
    if (indent === 0) {
      currentParent = trimmedName;
    }

    const canonicalName =
      indent > 0 && currentParent
        ? `${currentParent} - ${trimmedName}`
        : trimmedName;

    const menuGroup = normalizeText(rawRow[idxMenuGroup]);
    const category = normalizeText(rawRow[idxCategory]);
    const categoryWithGroup = [menuGroup, category].filter(Boolean).join(" > ");

    out.push({
      menuGroup,
      category: categoryWithGroup || null,
      canonicalName,
      menuPriceCents: parseMoneyToCents(rawRow[idxMenuPrice]),
      costCents: parseMoneyToCents(rawRow[idxCost]),
      mappedFlag: idxMapped >= 0 ? normalizeText(rawRow[idxMapped]) : null,
    });
  }

  const nameCounts = new Map<string, number>();
  return out.map((row) => {
    const key = row.canonicalName.toLowerCase();
    const next = (nameCounts.get(key) ?? 0) + 1;
    nameCounts.set(key, next);
    if (next === 1) return row;
    return {
      ...row,
      canonicalName: `${row.canonicalName} (${next})`,
    };
  });
}

function ymdAddDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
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

async function upsertCogsItem(
  client: PoolClient,
  input: {
    brandKey: string;
    catalogVersion: string;
    canonicalName: string;
    category: string | null;
  },
): Promise<UpsertItemResult> {
  const found = await client.query<{ id: number }>(
    `
      SELECT id
      FROM public.cogs_item
      WHERE brand_key = $1
        AND COALESCE(NULLIF(catalog_version, ''), 'v2') = $2
        AND lower(canonical_name) = lower($3)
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
          canonical_name = $2,
          category = COALESCE($3, category),
          catalog_version = $4,
          is_active = true,
          updated_at = now()
        WHERE id = $1
      `,
      [existingId, input.canonicalName, input.category, input.catalogVersion],
    );
    return { id: Number(existingId), action: "updated" };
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

  return { id: Number(inserted.rows[0].id), action: "inserted" };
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

  const activeWindow = await client.query<{ id: number }>(
    `
      SELECT id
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

async function main() {
  const rawArg1 = (process.argv[2] ?? "").trim();
  const rawArg2 = (process.argv[3] ?? "").trim();

  const effectiveStart =
    rawArg1 && isYmd(rawArg1) ? rawArg1 : DEFAULT_EFFECTIVE_START;
  if (!isYmd(effectiveStart)) {
    throw new Error(
      "Usage: npm run cogs:import-item-catalog -- [YYYY-MM-DD] [csvPath]",
    );
  }

  const csvPath = resolvePath(
    rawArg1 && !isYmd(rawArg1) ? rawArg1 : rawArg2 || undefined,
    DEFAULT_CATALOG_RELATIVE_PATH,
  );
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Catalog CSV not found: ${csvPath}`);
  }

  console.log(
    `[cogs:import-item-catalog] start brand=${BRAND_KEY} catalog_version=${CATALOG_VERSION} effective_start=${effectiveStart}`,
  );
  console.log(`[cogs:import-item-catalog] source=${COST_SOURCE}`);
  console.log(`[cogs:import-item-catalog] csv=${csvPath}`);

  const csvContent = fs.readFileSync(csvPath, "utf8");
  const parsedRows = parseCatalogRows(parseCsv(csvContent));

  const counters = {
    rowsRead: parsedRows.length,
    itemsInserted: 0,
    itemsUpdated: 0,
    costsInserted: 0,
    costsUpdated: 0,
    costsSkipped: 0,
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await ensureCogsItemCatalogSchema(client);

    for (const row of parsedRows) {
      const item = await upsertCogsItem(client, {
        brandKey: BRAND_KEY,
        catalogVersion: CATALOG_VERSION,
        canonicalName: toStoredCanonicalName(
          row.canonicalName,
          CATALOG_VERSION,
        ),
        category: row.category,
      });

      if (item.action === "inserted") counters.itemsInserted += 1;
      if (item.action === "updated") counters.itemsUpdated += 1;

      if (row.costCents === null) {
        counters.costsSkipped += 1;
        continue;
      }

      const notes = `menuItemPriceCents=${row.menuPriceCents === null ? "null" : row.menuPriceCents};mappedFlag=${row.mappedFlag ?? ""}`;
      const costResult = await upsertBrandDefaultCost(client, {
        cogsItemId: item.id,
        costCents: row.costCents,
        effectiveStart,
        notes,
      });
      if (costResult === "inserted") counters.costsInserted += 1;
      if (costResult === "updated") counters.costsUpdated += 1;
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  console.log(
    `[cogs:import-item-catalog] done rows=${counters.rowsRead} items_inserted=${counters.itemsInserted} items_updated=${counters.itemsUpdated} costs_inserted=${counters.costsInserted} costs_updated=${counters.costsUpdated} costs_skipped=${counters.costsSkipped}`,
  );
}

main()
  .catch((error) => {
    console.error("[cogs:import-item-catalog] failed", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
