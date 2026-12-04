import path from "node:path";
import type { Pool } from "pg";
import { catalogId } from "./importCatalog";
import {
  findItradePurchasePacks,
  applyItradePurchasePacks,
  reclassifyItradePurchases,
} from "./itradePackReviews";
import {
  canonicalNumber,
  inspectPurchaseHistory,
  insertPurchaseObservations,
  normalizedPurchaseUpc,
  type PurchaseObservation,
  type PurchaseProduct,
  type PurchaseStatus,
} from "./importPurchaseHistory";

type PricingException = {
  supplier: string;
  sku: string;
  name: string;
  rowCount: number;
  reasons: { status: PurchaseStatus; rowCount: number }[];
  caseUpcs?: string[];
};

export type PurchaseUploadResult = {
  status: "preview" | "imported" | "already_imported";
  year: number;
  fileName: string;
  sha256: string;
  rowCount: number;
  eligibleCount: number;
  excludedCount: number;
  errorCount: number;
  storeCount: number;
  sourceStart: string;
  sourceEnd: string;
  newRows: number;
  matchedRows: number;
  issues: string[];
  pricingExceptions: PricingException[];
  canImport: boolean;
};

type ComparableRow = Pick<
  PurchaseObservation,
  | "purchase_date"
  | "store_id"
  | "dc"
  | "sku"
  | "pack"
  | "pack_key"
  | "order_uom"
  | "raw_data"
  | "spend"
  | "cases"
  | "reported_case_price"
>;

// Product Analysis is grouped by day and distributor product details. Two accounts
// (or manufacturers) can report the same SKU at the same store on the same day.
function aggregateKey(row: ComparableRow) {
  const raw = row.raw_data;
  return JSON.stringify([
    row.purchase_date,
    row.store_id,
    row.dc.toUpperCase(),
    row.sku,
    raw["DC Account Number"]?.trim() || "",
    raw["DC Product MFC"]?.trim() || "",
    normalizedPurchaseUpc(raw["DC Product UPC"]),
    normalizedPurchaseUpc(raw.UPC?.trim() || raw["Master UPC"]),
    row.pack_key ?? row.pack,
    row.order_uom,
  ]);
}

function evidence(row: ComparableRow) {
  const raw = row.raw_data;
  return JSON.stringify([
    (raw["DC Product Desc"] ?? raw["DC Prod Desc"] ?? "").trim(),
    ...[row.cases, row.spend, row.reported_case_price].map((value) =>
      value === null ? null : canonicalNumber(value),
    ),
  ]);
}

export function comparePurchaseUpload(
  incoming: PurchaseObservation[],
  stored: ComparableRow[],
) {
  const prior = new Map<string, Set<string>>();
  for (const row of stored) {
    const key = aggregateKey(row);
    const values = prior.get(key) ?? new Set<string>();
    values.add(evidence(row));
    prior.set(key, values);
  }
  const additions: PurchaseObservation[] = [];
  let matchedRows = 0;
  let errorCount = 0;
  const issues: string[] = [];
  for (const row of incoming) {
    const key = aggregateKey(row);
    const value = evidence(row);
    const previous = prior.get(key);
    if (!previous) {
      additions.push(row);
      prior.set(key, new Set([value]));
    } else if (previous.has(value)) {
      matchedRows++;
    } else {
      errorCount++;
      if (issues.length < 10)
        issues.push(
          `Conflicting purchases for ${row.purchase_date}, store ${row.store_id}, ${row.dc}, SKU ${row.sku} (file row ${row.source_row}).`,
        );
    }
  }
  return { additions, matchedRows, errorCount, issues };
}

type StoredIdentity = {
  product_id: string;
  pack_key: string;
  upc: string | null;
  eligible: boolean;
};

// Only otherwise usable case prices provide case identity evidence. EA prices,
// credits, and invalid or mismatched packs are already excluded independently.
function classifyCasePrices(
  rows: PurchaseObservation[],
  history: StoredIdentity[],
) {
  const packs = new Map<string, { seen: Set<string>; trusted: Set<string> }>();
  function pack(productId: string, packKey: string) {
    const key = JSON.stringify([productId, packKey]);
    let identities = packs.get(key);
    if (!identities) {
      identities = { seen: new Set(), trusted: new Set() };
      packs.set(key, identities);
    }
    return identities;
  }
  for (const row of history) {
    const upc = normalizedPurchaseUpc(row.upc ?? undefined);
    if (!upc) continue;
    const identities = pack(row.product_id, row.pack_key);
    identities.seen.add(upc);
    if (row.eligible) identities.trusted.add(upc);
  }
  const candidates = rows.filter(
    (row) => row.status === "eligible" && row.product_id && row.pack_key,
  );
  for (const row of candidates) {
    const upc = normalizedPurchaseUpc(row.raw_data["DC Product UPC"]);
    if (upc) pack(row.product_id!, row.pack_key!).seen.add(upc);
  }
  const conflicts = new Map<PurchaseObservation, Set<string>>();
  for (const row of candidates) {
    const identities = pack(row.product_id!, row.pack_key!);
    if (identities.seen.size < 2) continue;
    const upc = normalizedPurchaseUpc(row.raw_data["DC Product UPC"]);
    if (upc && identities.trusted.size === 1 && identities.trusted.has(upc))
      continue;
    row.status = "identity_conflict";
    conflicts.set(row, identities.seen);
  }
  return conflicts;
}

function pricingExceptions(
  rows: PurchaseObservation[],
  catalog: PurchaseProduct[],
  conflicts: Map<PurchaseObservation, Set<string>>,
): PricingException[] {
  const names = new Map(catalog.map((product) => [product.id, product.name]));
  const groups = new Map<string, PricingException>();
  for (const row of rows) {
    if (row.status === "eligible") continue;
    const supplier = row.supplier || row.dc;
    const key = JSON.stringify([supplier, row.sku]);
    let group = groups.get(key);
    if (!group) {
      group = {
        supplier,
        sku: row.sku,
        name:
          names.get(row.product_id ?? "") ||
          row.raw_data["DC Product Desc"] ||
          row.raw_data["DC Prod Desc"] ||
          "",
        rowCount: 0,
        reasons: [],
      };
      groups.set(key, group);
    }
    group.rowCount++;
    let reason = group.reasons.find((reason) => reason.status === row.status);
    if (!reason) {
      reason = { status: row.status, rowCount: 0 };
      group.reasons.push(reason);
    }
    reason.rowCount++;
    const upcs = conflicts.get(row);
    if (upcs)
      group.caseUpcs = [
        ...new Set([...(group.caseUpcs ?? []), ...upcs]),
      ].sort();
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.rowCount - a.rowCount ||
      a.supplier.localeCompare(b.supplier) ||
      a.sku.localeCompare(b.sku),
  );
}

function uploadError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

export async function ingestPurchaseUpload(
  pool: Pick<Pool, "query" | "connect">,
  options: {
    filePath: string;
    fileName: string;
    apply: boolean;
    actorId: string;
    expectedSha256?: string;
  },
): Promise<PurchaseUploadResult> {
  const client = await pool.connect();
  try {
    await client.query(
      options.apply
        ? "BEGIN"
        : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    if (options.apply)
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "recipe_catalog:mooyah:products",
      ]);
    const catalog = await client.query<PurchaseProduct>(
      "SELECT id,supplier,sku,name,pack FROM recipe_catalog.products WHERE brand_key='mooyah' ORDER BY id",
    );
    if (!catalog.rowCount)
      throw uploadError(
        409,
        "The MOOYAH supplier catalog has not been loaded.",
      );
    const data = await inspectPurchaseHistory(
      options.filePath,
      catalog.rows,
      null,
    ).catch((error) => {
      if (error && typeof error.code === "string") throw error;
      throw uploadError(422, error.message);
    });
    if (
      options.expectedSha256 !== undefined &&
      options.expectedSha256 !== data.sourceSha256
    )
      throw uploadError(
        409,
        "The file differs from the preview. Preview it again.",
      );
    if (options.apply && !options.actorId?.trim())
      throw uploadError(400, "An administrator is required.");
    const result: PurchaseUploadResult = {
      status: "preview",
      year: data.year,
      fileName: path.basename(options.fileName),
      sha256: data.sourceSha256,
      rowCount: data.observations.length,
      eligibleCount: 0,
      excludedCount: 0,
      errorCount: 0,
      storeCount: new Set(
        data.observations.map((row) => row.store_id).filter(Boolean),
      ).size,
      sourceStart: data.sourceStart,
      sourceEnd: data.sourceEnd,
      newRows: 0,
      matchedRows: 0,
      issues: [],
      pricingExceptions: [],
      canImport: false,
    };
    if (options.apply) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "recipe_catalog:mooyah:purchase-history",
      ]);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `recipe_catalog:mooyah:purchase-history:${data.year}`,
      ]);
    }
    const exactFile = await client.query(
      "SELECT id FROM recipe_catalog.purchase_imports WHERE brand_key='mooyah' AND year=$1 AND status='active' AND source_sha256=$2 LIMIT 1",
      [data.year, data.sourceSha256],
    );
    if (exactFile.rowCount) {
      result.status = "already_imported";
      result.matchedRows = result.rowCount;
    } else {
      const stored = await client.query<ComparableRow>(
        `SELECT o.purchase_date::text,o.store_id,o.dc,o.sku,o.pack,o.pack_key,o.order_uom,
           o.spend::text,o.cases::text,o.reported_case_price::text,
           jsonb_strip_nulls(jsonb_build_object(
             'DC Account Number',o.raw_data->>'DC Account Number','DC Product MFC',o.raw_data->>'DC Product MFC',
             'DC Product UPC',o.raw_data->>'DC Product UPC','UPC',o.raw_data->>'UPC','Master UPC',o.raw_data->>'Master UPC',
             'DC Product Desc',COALESCE(o.raw_data->>'DC Product Desc',o.raw_data->>'DC Prod Desc'))) AS raw_data
         FROM recipe_catalog.purchase_observations o JOIN recipe_catalog.purchase_imports i
           ON i.brand_key=o.brand_key AND i.id=o.import_id
         WHERE i.brand_key='mooyah' AND i.status='active' AND i.year=$1 AND o.purchase_date BETWEEN $2 AND $3`,
        [data.year, data.sourceStart, data.sourceEnd],
      );
      const { additions, matchedRows, errorCount, issues } =
        comparePurchaseUpload(data.observations, stored.rows);
      result.matchedRows = matchedRows;
      result.newRows = additions.length;
      result.errorCount = errorCount;
      result.issues = issues;
      const packs = await findItradePurchasePacks(client, {
        rows: additions,
        catalog: catalog.rows,
      });
      reclassifyItradePurchases(additions, packs);
      const products = [
        ...new Set(
          additions
            .filter((row) => row.status === "eligible")
            .map((row) => row.product_id!),
        ),
      ];
      const history = products.length
        ? await client.query<StoredIdentity>(
            `SELECT o.product_id,o.pack_key,o.raw_data->>'DC Product UPC' AS upc,bool_or(o.status='eligible') AS eligible
         FROM recipe_catalog.purchase_observations o JOIN recipe_catalog.purchase_imports i
           ON i.brand_key=o.brand_key AND i.id=o.import_id
         WHERE i.brand_key='mooyah' AND i.status='active' AND o.product_id=ANY($1::uuid[])
           AND o.pack_key IS NOT NULL AND o.order_uom='CS' AND o.status IN ('eligible','identity_conflict')
         GROUP BY o.product_id,o.pack_key,o.raw_data->>'DC Product UPC'`,
            [products],
          )
        : { rows: [] };
      const conflicts = classifyCasePrices(additions, history.rows);
      result.pricingExceptions = pricingExceptions(
        additions,
        catalog.rows,
        conflicts,
      );
      result.eligibleCount = additions.filter(
        (row) => row.status === "eligible",
      ).length;
      result.excludedCount = additions.length - result.eligibleCount;
      if (result.errorCount && options.apply)
        throw uploadError(
          409,
          result.issues[0] ?? "Conflicting purchases. Review the preview.",
        );
      result.canImport = result.newRows > 0 && result.errorCount === 0;
      if (!result.newRows && !result.errorCount)
        result.status = "already_imported";
      if (options.apply && result.canImport) {
        await applyItradePurchasePacks(client, packs);
        const version = "mooyah-incremental-product-analysis-v2";
        const id = catalogId(
          "mooyah",
          version,
          data.sourceSha256,
          data.catalogSha256,
        );
        const counts: Record<string, number> = {};
        const dates = additions.map((row) => row.purchase_date).sort();
        for (const row of additions)
          counts[row.status] = (counts[row.status] ?? 0) + 1;
        await client.query(
          `INSERT INTO recipe_catalog.purchase_imports
           (id,brand_key,source_file,source_sha256,catalog_sha256,parser_version,year,source_start,source_end,row_count,counts,status,uploaded_by)
           VALUES ($1,'mooyah',$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'active',$11)`,
          [
            id,
            result.fileName,
            data.sourceSha256,
            data.catalogSha256,
            version,
            data.year,
            dates[0],
            dates.at(-1),
            additions.length,
            JSON.stringify(counts),
            options.actorId,
          ],
        );
        await insertPurchaseObservations(client, id, additions);
        result.status = "imported";
        result.canImport = false;
      }
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
