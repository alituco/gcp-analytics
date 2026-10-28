import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Pool } from "pg";

import {
  assertCatalogImportEnvironment,
  canonicalJson,
  catalogId,
} from "./importCatalog";

export const PURCHASE_HISTORY_VERSION =
  "mooyah-2025-exact-supplier-sku-pack-v2";
export function assertPurchaseHistoryYear(year: number): void {
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    throw new Error(
      "Purchase history year must be an integer from 2000 to 2100",
    );
}

export function purchaseHistoryVersion(year: number): string {
  assertPurchaseHistoryYear(year);
  // Preserve the identity of already-loaded 2025 imports.
  return year === 2025
    ? PURCHASE_HISTORY_VERSION
    : `mooyah-${year}-exact-supplier-sku-pack-v3`;
}

const DC_NAME_HEADERS = ["Dc Name", "DC Name"] as const;
const DC_DESCRIPTION_HEADERS = ["DC Prod Desc", "DC Product Desc"] as const;

function purchaseHeader(
  headers: string[],
  aliases: readonly string[],
  required: boolean,
): string | undefined {
  const matches = aliases.filter((alias) => headers.includes(alias));
  if (matches.length > 1)
    throw new Error(`Ambiguous purchase CSV headers: ${matches.join(", ")}`);
  if (required && matches.length === 0)
    throw new Error(`Missing purchase column ${aliases.join(" or ")}`);
  return matches[0];
}

type SourceRow = Record<string, string>;
export type PurchaseProduct = {
  id: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
};
export type PurchaseStatus =
  | "eligible"
  | "unmatched_product"
  | "invalid_amount"
  | "credit"
  | "zero_quantity"
  | "zero_spend"
  | "pack_mismatch"
  | "pack_unverified"
  | "unsupported_billing_unit"
  | "price_not_reconciled"
  | "identity_conflict";
export type PurchaseObservation = {
  source_row: number;
  purchase_date: string;
  product_id: string | null;
  supplier: string | null;
  dc: string;
  sku: string;
  store_id: string;
  pack: string | null;
  pack_key: string | null;
  order_uom: string;
  spend: string | null;
  cases: string | null;
  reported_case_price: string | null;
  status: PurchaseStatus;
  raw_data: SourceRow;
};
export type PurchaseInspection = {
  year: number;
  sourceFile: string;
  sourceSha256: string;
  catalogSha256: string;
  sourceStart: string;
  sourceEnd: string;
  observations: PurchaseObservation[];
  counts: Record<string, number>;
  importId: string;
};

export function purchaseSupplier(dc: string): string | null {
  const value = dc.trim().toUpperCase();
  if (value.startsWith("SYSCO")) return "Sysco";
  if (value.startsWith("BEN E. KEITH")) return "Ben E. Keith";
  if (value.startsWith("GORDON FOOD SERVICE")) return "Gordon Food Service";
  if (value.startsWith("SHAMROCK")) return "Shamrock Foods";
  return null;
}

export function purchaseNumber(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  if (!Number.isFinite(Number(value))) return null;
  return value;
}

function canonicalNumber(value: string): string {
  const [whole = "", fraction = ""] = value.replace(/^\+/, "").split(".");
  const integer = whole.replace(/^0+(?=\d)/, "") || "0";
  const decimals = fraction.replace(/0+$/, "");
  return `${integer}${decimals ? `.${decimals}` : ""}`;
}

/** Normalize numeric spelling/spacing only, without unit conversions. */
export function purchasePackKey(
  pack: string | null | undefined,
): string | null {
  if (!pack) return null;
  const match =
    /^\s*(\d+(?:\.\d*)?|\.\d+)\s*[x×]\s*(\d+(?:\.\d*)?|\.\d+)\s*([A-Za-z][A-Za-z /]*|1N)\s*$/i.exec(
      pack,
    );
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return null;
  return `${canonicalNumber(match[1]!)}x${canonicalNumber(match[2]!)} ${match[3]!.trim().replace(/\s+/g, " ").toUpperCase()}`;
}

function observationStatus(
  row: PurchaseObservation,
  product: PurchaseProduct | undefined,
): PurchaseStatus {
  if (!product) return "unmatched_product";
  if (row.spend === null || row.cases === null) return "invalid_amount";
  if (Number(row.spend) < 0 || Number(row.cases) < 0) return "credit";
  if (Number(row.cases) === 0) return "zero_quantity";
  if (Number(row.spend) === 0) return "zero_spend";
  const catalogPack = purchasePackKey(product.pack);
  if (!row.pack_key || !catalogPack) return "pack_unverified";
  if (row.pack_key !== catalogPack) return "pack_mismatch";
  if (row.order_uom !== "CS") return "unsupported_billing_unit";
  // The source's EA quantities are not proven case equivalents, even where
  // spend / quantity agrees with its reported "Avg Price Per Case" column.
  if (
    row.reported_case_price === null ||
    Number(row.reported_case_price) <= 0 ||
    Math.abs(
      Number(row.spend) / Number(row.cases) - Number(row.reported_case_price),
    ) > 0.011
  )
    return "price_not_reconciled";
  return "eligible";
}

export function parsePurchaseObservation(
  raw: SourceRow,
  sourceRow: number,
  products: Map<string, PurchaseProduct>,
  year = 2025,
): PurchaseObservation | null {
  assertPurchaseHistoryYear(year);
  if ((raw.CONCEPT ?? "").trim().toUpperCase() !== "MOOYAH") return null;
  const date = /^(\d{4}-\d{2}-\d{2})(?::.*)?$/.exec(
    (raw["Transaction Day"] ?? "").trim(),
  )?.[1];
  if (
    !date ||
    Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
  )
    throw new Error(
      `Invalid MOOYAH transaction date at source row ${sourceRow}`,
    );
  if (!date.startsWith(`${year}-`)) return null;
  const nameHeader = purchaseHeader(Object.keys(raw), DC_NAME_HEADERS, true)!;
  purchaseHeader(Object.keys(raw), DC_DESCRIPTION_HEADERS, year !== 2025);
  const dc = (raw[nameHeader] ?? "").trim();
  const supplier = purchaseSupplier(dc);
  const sku = (raw.DCPN ?? "").trim();
  const product = products.get(JSON.stringify([supplier, sku]));
  const quantity = (raw["DC Product Pck Qty"] ?? "").trim();
  const size = (raw["DC Product Pck Sz"] ?? "").trim();
  const pack = quantity && size ? `${quantity} x ${size}` : null;
  const row: PurchaseObservation = {
    source_row: sourceRow,
    purchase_date: date,
    product_id: product?.id ?? null,
    supplier,
    dc,
    sku,
    store_id: (raw.Store ?? "").trim(),
    pack,
    pack_key: purchasePackKey(pack),
    order_uom: (raw["DC Product UOM"] ?? "").trim().toUpperCase(),
    spend: purchaseNumber(raw["Total Purchases"]),
    cases: purchaseNumber(raw["Total Cases"]),
    reported_case_price: purchaseNumber(raw["Avg Price Per Case"]),
    status: "unmatched_product",
    raw_data: raw,
  };
  row.status = observationStatus(row, product);
  return row;
}

/** Streaming CSV parser preserves quoted commas/newlines and physical source rows. */
export async function readPurchaseCsv(
  filePath: string,
  onRecord: (cells: string[], row: number) => void,
): Promise<string> {
  const hash = createHash("sha256");
  const decoder = new StringDecoder("utf8");
  let cells: string[] = [],
    field = "",
    quoted = false,
    pendingQuote = false;
  let physicalRow = 1,
    recordRow = 1,
    atStart = true;
  const consume = (text: string) => {
    for (const char of text) {
      if (atStart) {
        atStart = false;
        if (char === "\uFEFF") continue;
      }
      if (quoted && pendingQuote) {
        if (char === '"') {
          field += '"';
          pendingQuote = false;
          continue;
        }
        quoted = false;
        pendingQuote = false;
        if (char !== "," && char !== "\r" && char !== "\n")
          throw new Error(
            `Unexpected character after quoted CSV field at row ${physicalRow}`,
          );
      }
      if (quoted) {
        if (char === '"') pendingQuote = true;
        else {
          field += char;
          if (char === "\n") physicalRow++;
        }
        continue;
      }
      if (char === '"') {
        if (field)
          throw new Error(`Unexpected CSV quote at row ${physicalRow}`);
        quoted = true;
      } else if (char === ",") {
        cells.push(field);
        field = "";
      } else if (char === "\n") {
        cells.push(field);
        onRecord(cells, recordRow);
        cells = [];
        field = "";
        physicalRow++;
        recordRow = physicalRow;
      } else if (char !== "\r") field += char;
    }
  };
  for await (const chunk of createReadStream(filePath)) {
    const bytes = chunk as Buffer;
    hash.update(bytes);
    consume(decoder.write(bytes));
  }
  consume(decoder.end());
  if (quoted && !pendingQuote) throw new Error("Unterminated quoted CSV field");
  if (field || cells.length) {
    cells.push(field);
    onRecord(cells, recordRow);
  }
  return hash.digest("hex");
}

export async function inspectPurchaseHistory(
  filePath: string,
  catalog: PurchaseProduct[],
  year = 2025,
): Promise<PurchaseInspection> {
  assertPurchaseHistoryYear(year);
  const products = new Map(
    catalog.map((product) => [
      JSON.stringify([product.supplier, product.sku]),
      product,
    ]),
  );
  if (products.size !== catalog.length)
    throw new Error("Duplicate supplier/SKU catalog identities");
  const catalogSha256 = createHash("sha256")
    .update(
      canonicalJson([...catalog].sort((a, b) => a.id.localeCompare(b.id))),
    )
    .digest("hex");
  let headers: string[] | null = null;
  const observations: PurchaseObservation[] = [];
  const sourceSha256 = await readPurchaseCsv(filePath, (cells, sourceRow) => {
    if (!headers) {
      if (
        cells[0] !== "Transaction Day" ||
        !cells.includes("DCPN") ||
        !cells.includes("CONCEPT")
      )
        return;
      if (new Set(cells).size !== cells.length)
        throw new Error("Duplicate purchase CSV headers");
      purchaseHeader(cells, DC_NAME_HEADERS, true);
      purchaseHeader(cells, DC_DESCRIPTION_HEADERS, year !== 2025);
      for (const required of [
        "Store",
        "DC Product Pck Qty",
        "DC Product Pck Sz",
        "DC Product UOM",
        "Total Purchases",
        "Total Cases",
        "Avg Price Per Case",
        "DC Product UPC",
      ])
        if (!cells.includes(required))
          throw new Error(`Missing purchase column ${required}`);
      headers = cells;
      return;
    }
    if (cells.every((cell) => cell === "")) return;
    if (cells.length !== headers.length)
      throw new Error(`Column count mismatch at source row ${sourceRow}`);
    const raw = Object.fromEntries(
      headers.map((header, i) => [header, cells[i]!]),
    ) as SourceRow;
    const row = parsePurchaseObservation(raw, sourceRow, products, year);
    if (row) observations.push(row);
  });
  if (!headers || !observations.length)
    throw new Error(`No ${year} MOOYAH purchase observations found`);
  // A supplier SKU/pack with conflicting observed UPC identities is held out.
  const upcs = new Map<string, Set<string>>();
  for (const row of observations) {
    if (!row.product_id || !row.pack_key) continue;
    const upc = (row.raw_data["DC Product UPC"] ?? "").trim();
    if (!upc || /^(?:0+|UNKNOWN|NOT ASSIGNED|N\/?A|NULL)$/i.test(upc)) continue;
    const key = JSON.stringify([row.product_id, row.pack_key]);
    const identities = upcs.get(key) ?? new Set<string>();
    // UPC-A / EAN-13 can be represented as zero-padded GTIN-14.
    // Keep nonstandard identifiers intact and preserve genuinely distinct GTINs.
    identities.add(/^\d{12,14}$/.test(upc) ? upc.padStart(14, "0") : upc);
    upcs.set(key, identities);
  }
  for (const row of observations) {
    if (
      row.status === "eligible" &&
      (upcs.get(JSON.stringify([row.product_id, row.pack_key]))?.size ?? 0) > 1
    )
      row.status = "identity_conflict";
  }
  const counts: Record<string, number> = {};
  for (const row of observations)
    counts[row.status] = (counts[row.status] ?? 0) + 1;
  const dates = observations.map((row) => row.purchase_date).sort();
  return {
    year,
    sourceFile: path.basename(filePath),
    sourceSha256,
    catalogSha256,
    sourceStart: dates[0]!,
    sourceEnd: dates.at(-1)!,
    observations,
    counts,
    importId: catalogId(
      "mooyah",
      "purchase-history",
      String(year),
      purchaseHistoryVersion(year),
      sourceSha256,
      catalogSha256,
    ),
  };
}

export async function importPurchaseHistory(
  pool: Pick<Pool, "connect">,
  inspection: PurchaseInspection,
  apply: boolean,
  environment: NodeJS.ProcessEnv = process.env,
) {
  assertCatalogImportEnvironment(environment);
  assertPurchaseHistoryYear(inspection.year);
  const yearPrefix = `${inspection.year}-`;
  const isSelectedYearDate = (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(yearPrefix))
      return false;
    const parsed = new Date(`${date}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.valueOf()) &&
      parsed.toISOString().slice(0, 10) === date
    );
  };
  if (
    !inspection.observations.length ||
    !isSelectedYearDate(inspection.sourceStart) ||
    !isSelectedYearDate(inspection.sourceEnd) ||
    inspection.observations.some(
      (row) => !isSelectedYearDate(row.purchase_date),
    )
  )
    throw new Error(
      "Purchase inspection dates must all belong to its selected year",
    );
  const dates = inspection.observations.map((row) => row.purchase_date).sort();
  if (
    inspection.sourceStart !== dates[0] ||
    inspection.sourceEnd !== dates.at(-1)
  )
    throw new Error(
      "Purchase inspection date bounds do not match its observations",
    );
  const summary = {
    year: inspection.year,
    parserVersion: purchaseHistoryVersion(inspection.year),
    importId: inspection.importId,
    sourceFile: inspection.sourceFile,
    sourceSha256: inspection.sourceSha256,
    sourceStart: inspection.sourceStart,
    sourceEnd: inspection.sourceEnd,
    observations: inspection.observations.length,
    counts: inspection.counts,
    matchedProducts: new Set(
      inspection.observations.flatMap((row) =>
        row.product_id ? [row.product_id] : [],
      ),
    ).size,
    eligibleProducts: new Set(
      inspection.observations.flatMap((row) =>
        row.status === "eligible" && row.product_id ? [row.product_id] : [],
      ),
    ).size,
    matchedObservations: inspection.observations.filter(
      (row) => row.product_id !== null,
    ).length,
  };
  if (!apply) return { ...summary, status: "validated" as const };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `recipe_catalog:mooyah:purchase-history:${inspection.year}`,
    ]);
    const prior = await client.query<{
      status: string;
      year: number;
      row_count: number;
      actual_count: string;
    }>(
      `SELECT imported.status, imported.year, imported.row_count,
       (SELECT count(*) FROM recipe_catalog.purchase_observations observed WHERE observed.brand_key = imported.brand_key AND observed.import_id = imported.id) AS actual_count
       FROM recipe_catalog.purchase_imports imported WHERE imported.brand_key = 'mooyah' AND imported.id = $1`,
      [inspection.importId],
    );
    if (prior.rows[0]) {
      const previous = prior.rows[0];
      if (
        previous.status !== "active" ||
        previous.year !== inspection.year ||
        Number(previous.actual_count) !== inspection.observations.length ||
        previous.row_count !== inspection.observations.length
      )
        throw new Error("Existing purchase import is superseded or incomplete");
      await client.query("COMMIT");
      return { ...summary, status: "already_loaded" as const };
    }
    await client.query(
      "UPDATE recipe_catalog.purchase_imports SET status = 'superseded' WHERE brand_key = 'mooyah' AND year = $1 AND status = 'active'",
      [inspection.year],
    );
    await client.query(
      `INSERT INTO recipe_catalog.purchase_imports
       (id,brand_key,source_file,source_sha256,catalog_sha256,parser_version,year,source_start,source_end,row_count,counts,status)
       VALUES ($1,'mooyah',$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'active')`,
      [
        inspection.importId,
        inspection.sourceFile,
        inspection.sourceSha256,
        inspection.catalogSha256,
        purchaseHistoryVersion(inspection.year),
        inspection.year,
        inspection.sourceStart,
        inspection.sourceEnd,
        inspection.observations.length,
        JSON.stringify(inspection.counts),
      ],
    );
    for (
      let offset = 0;
      offset < inspection.observations.length;
      offset += 400
    ) {
      const batch = inspection.observations
        .slice(offset, offset + 400)
        .map((row) => ({
          ...row,
          id: catalogId(inspection.importId, String(row.source_row)),
        }));
      const result = await client.query(
        `INSERT INTO recipe_catalog.purchase_observations
         (id,brand_key,import_id,source_row,purchase_date,product_id,supplier,dc,sku,store_id,pack,pack_key,order_uom,spend,cases,reported_case_price,status,raw_data)
         SELECT id,'mooyah',$1,source_row,purchase_date,product_id,supplier,dc,sku,store_id,pack,pack_key,order_uom,spend,cases,reported_case_price,status,raw_data
         FROM jsonb_to_recordset($2::jsonb) AS incoming(id uuid,source_row integer,purchase_date date,product_id uuid,supplier text,dc text,sku text,store_id text,pack text,pack_key text,order_uom text,spend numeric,cases numeric,reported_case_price numeric,status text,raw_data jsonb)`,
        [inspection.importId, JSON.stringify(batch)],
      );
      if (result.rowCount !== batch.length)
        throw new Error("Purchase observation insert count mismatch");
    }
    await client.query("COMMIT");
    return { ...summary, status: "loaded" as const };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
