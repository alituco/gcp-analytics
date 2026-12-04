import type { Pool } from "pg";

import { physicalPack } from "../costing/recipeCostHistory";
import {
  normalizedPurchaseUpc,
  observationStatus,
  type PurchaseObservation,
  type PurchaseProduct,
} from "./importPurchaseHistory";

type PackEvidence = {
  product_id: string;
  pack_key: string | null;
  upc: string | null;
  conflict: boolean;
  eligible_price: boolean;
};

type ItradePurchasePack = { productId: string; packKey: string };

const usableCasePrice = `o.order_uom = 'CS' AND o.cases > 0 AND o.spend > 0
  AND o.reported_case_price > 0
  AND abs(o.spend::double precision / nullif(o.cases::double precision, 0)
    - o.reported_case_price::double precision) <= 0.011`;

export async function findItradePurchasePacks(
  db: Pick<Pool, "query">,
  upload?: { rows: PurchaseObservation[]; catalog: PurchaseProduct[] },
): Promise<ItradePurchasePack[]> {
  let productIds: string[] | undefined;
  const incoming: PackEvidence[] = [];
  if (upload) {
    const missingPack = new Set(
      upload.catalog.filter((p) => !p.pack?.trim()).map((p) => p.id),
    );
    const touched = new Set<string>();
    for (const row of upload.rows) {
      if (
        !row.product_id ||
        !missingPack.has(row.product_id) ||
        row.order_uom !== "CS"
      )
        continue;
      touched.add(row.product_id);
      incoming.push({
        product_id: row.product_id,
        pack_key: row.pack_key,
        upc: row.raw_data["DC Product UPC"] ?? null,
        conflict: row.status === "identity_conflict",
        eligible_price:
          observationStatus(row, { pack: row.pack_key }) === "eligible",
      });
    }
    if (!touched.size) return [];
    productIds = [...touched];
  }

  const history = await db.query<PackEvidence>(
    `SELECT p.id AS product_id, o.pack_key, o.raw_data->>'DC Product UPC' AS upc,
            bool_or(o.status='identity_conflict') AS conflict,
            bool_or(o.status='pack_unverified' AND ${usableCasePrice}) AS eligible_price
       FROM recipe_catalog.products p
       JOIN recipe_catalog.purchase_observations o ON o.brand_key=p.brand_key AND o.product_id=p.id
       JOIN recipe_catalog.purchase_imports i ON i.brand_key=o.brand_key AND i.id=o.import_id AND i.status='active'
      WHERE p.brand_key='mooyah' AND nullif(trim(p.pack), '') IS NULL AND o.order_uom='CS'
        ${productIds ? "AND p.id = ANY($1::uuid[])" : ""}
      GROUP BY p.id, o.pack_key, o.raw_data->>'DC Product UPC'`,
    productIds ? [productIds] : [],
  );
  // Credits and invalid prices can contradict a product's identity. At least
  // one reconciled purchase is also required before adopting its case pack.
  const products = new Map<string, PackEvidence[]>();
  for (const row of [...history.rows, ...incoming]) {
    const rows = products.get(row.product_id);
    if (rows) rows.push(row);
    else products.set(row.product_id, [row]);
  }

  const packs: ItradePurchasePack[] = [];
  for (const [productId, rows] of products) {
    const packKey = rows[0]!.pack_key;
    if (!packKey || !Number.isFinite(physicalPack(packKey)?.quantity)) continue;
    if (!rows.some((row) => row.eligible_price)) continue;
    if (rows.some((row) => row.conflict || row.pack_key !== packKey)) continue;
    const upcs = new Set(
      rows
        .map((row) => normalizedPurchaseUpc(row.upc ?? undefined))
        .filter(Boolean),
    );
    if (upcs.size <= 1) packs.push({ productId, packKey });
  }
  return packs;
}

export function reclassifyItradePurchases(
  rows: PurchaseObservation[],
  packs: ItradePurchasePack[],
) {
  const products = new Map(
    packs.map(({ productId, packKey }) => [productId, { pack: packKey }]),
  );
  for (const row of rows) {
    const product = row.product_id && products.get(row.product_id);
    if (product && row.status === "pack_unverified")
      row.status = observationStatus(row, product);
  }
}

// Caller holds the product catalog lock and a transaction through the purchase import.
export async function applyItradePurchasePacks(
  db: Pick<Pool, "query">,
  packs: ItradePurchasePack[],
) {
  if (!packs.length) return { products: 0, eligibleRows: 0 };
  const values = [packs.map((p) => p.productId), packs.map((p) => p.packKey)];
  const products = await db.query(
    `UPDATE recipe_catalog.products p SET pack=s.pack,
            source_data=p.source_data || jsonb_build_object('itradePurchasePack',
              jsonb_build_object('packKey',s.pack,'importedAt',now())), updated_at=now()
       FROM unnest($1::uuid[], $2::text[]) AS s(id,pack)
      WHERE p.brand_key='mooyah' AND p.id=s.id AND nullif(trim(p.pack), '') IS NULL`,
    values,
  );
  if (products.rowCount !== packs.length)
    throw new Error("iTrade purchase pack update count mismatch");
  const changed = await db.query<{ import_id: string; total: number }>(
    `WITH promoted AS (
       UPDATE recipe_catalog.purchase_observations o SET status=CASE
          WHEN o.spend IS NULL OR o.cases IS NULL THEN 'invalid_amount'
          WHEN o.spend < 0 OR o.cases < 0 THEN 'credit'
          WHEN o.cases = 0 THEN 'zero_quantity'
          WHEN o.spend = 0 THEN 'zero_spend'
          WHEN o.pack_key <> s.pack THEN 'pack_mismatch'
          WHEN o.order_uom IS DISTINCT FROM 'CS' THEN 'unsupported_billing_unit'
          WHEN ${usableCasePrice} THEN 'eligible'
          ELSE 'price_not_reconciled' END
         FROM recipe_catalog.purchase_imports i, unnest($1::uuid[], $2::text[]) AS s(id,pack)
        WHERE i.brand_key=o.brand_key AND i.id=o.import_id AND i.status='active'
          AND o.brand_key='mooyah' AND o.product_id=s.id AND o.pack_key IS NOT NULL
          AND o.status='pack_unverified'
       RETURNING o.import_id,o.status
     ) SELECT import_id,(count(*) FILTER (WHERE status='eligible'))::int AS total
         FROM promoted GROUP BY import_id`,
    values,
  );
  if (changed.rows.length) {
    await db.query(
      `UPDATE recipe_catalog.purchase_imports i SET counts=recount.counts
         FROM (SELECT import_id,jsonb_object_agg(status,total) AS counts
                 FROM (SELECT import_id,status,count(*) AS total
                         FROM recipe_catalog.purchase_observations
                        WHERE brand_key='mooyah' AND import_id=ANY($1::uuid[])
                        GROUP BY import_id,status) groups
                GROUP BY import_id) recount
        WHERE i.brand_key='mooyah' AND i.id=recount.import_id`,
      [changed.rows.map((row) => row.import_id)],
    );
  }
  return {
    products: packs.length,
    eligibleRows: changed.rows.reduce((sum, row) => sum + row.total, 0),
  };
}

export async function backfillItradePurchasePacks(db: Pick<Pool, "connect">) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "recipe_catalog:mooyah:products",
    ]);
    const result = await applyItradePurchasePacks(
      client,
      await findItradePurchasePacks(client),
    );
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
