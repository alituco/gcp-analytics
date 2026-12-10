import { getInvoiceWarningClassifier } from "../services/recipeCatalog/imports/itradeInvoiceWarnings";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { catalogId } from "../services/recipeCatalog/imports/importCatalog";
import { approvedPackRecoverySql } from "../services/recipeCatalog/rules/purchases/approvedPurchaseConversions";
import { reviewedPurchaseCtes } from "./recipeCatalogReviewedPurchases";

type Db = Pick<PoolClient, "query">;
export class PurchaseReviewError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const key =
  "recipe_catalog.itrade_format_key(coalesce(o.supplier,o.dc),o.sku,coalesce(o.pack_key,o.pack),o.order_uom,o.raw_data)";
type Group = {
  id: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  billing: string;
  ingredientIds: string[];
  ingredients: string[];
  productId: string | null;
  count: number;
  stores: number;
  masterCount: string | null;
  masterSize: string | null;
  masterUnit: string | null;
  upc: string | null;
  mpn: string | null;
  reasons: string[];
  previous: string[];
  basis: string | null;
  catalogPack: string | null;
  unmappedMeasurement: boolean;
  latest: string;
  samples: {
    id: string;
    store: string;
    date: string;
    qty: number;
    spend: number;
    price: number | null;
  }[];
};

async function groups(
  db: Db,
  target?: { id: string; supplier: string; sku: string },
  importId?: string,
) {
  const params = target
    ? ["mooyah", target.supplier, target.sku, target.id]
    : ["mooyah"];
  if (importId) params.push(importId);
  const rows = await db.query<Group>(
    `WITH ${reviewedPurchaseCtes}, linked AS (
    SELECT ip.product_id,array_agg(i.id::text ORDER BY i.name) ids,array_agg(i.name ORDER BY i.name) names
    FROM recipe_catalog.ingredient_products ip JOIN recipe_catalog.ingredients i ON i.id=ip.ingredient_id AND i.brand_key=ip.brand_key
    JOIN recipe_catalog.imports src ON src.id=i.source_import_id AND src.status='active'
    WHERE ip.brand_key=$1 AND ip.mapping_status IN ('accepted','source_match') AND NOT EXISTS (
      SELECT 1 FROM recipe_catalog.product_match_reviews v WHERE (v.brand_key,v.product_id,v.ingredient_id)=(ip.brand_key,ip.product_id,ip.ingredient_id) AND v.decision='bad')
    GROUP BY ip.product_id
  ), pending AS (
    SELECT ${key} id,o.id observation,coalesce(o.supplier,o.dc) supplier,o.sku,o.pack,o.order_uom billing,
      coalesce(nullif(o.raw_data->>'DC Product Desc',''),nullif(o.raw_data->>'DC Prod Desc',''),nullif(o.raw_data->>'Product Desc',''),product.name,o.sku) name,
      o.store_id,o.purchase_date,o.cases,o.spend,o.reported_case_price,o.status,o.raw_data,product.id product_id,product.pack AS catalog_pack,l.ids,l.names,
      ((r.id IS NULL AND o.status IN ('pack_mismatch','unsupported_billing_unit','pack_unverified','unmatched_product')
         AND NOT coalesce(${approvedPackRecoverySql()},false))
        OR (r.id IS NOT NULL AND r.cases IS NULL AND o.status='eligible')) AS unmapped_measurement
    FROM recipe_catalog.purchase_observations o
    JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'
    LEFT JOIN recipe_catalog.products product ON product.brand_key=o.brand_key AND product.supplier=coalesce(o.supplier,o.dc) AND product.sku=o.sku
    LEFT JOIN linked l ON l.product_id=product.id LEFT JOIN reviewed_cases r ON r.id=o.id
    WHERE o.brand_key=$1 AND o.sku<>'' AND coalesce(o.supplier,o.dc)<>'' AND o.cases>0 AND o.spend>0
      AND o.purchase_date BETWEEN greatest(imported.source_start,make_date(imported.year,1,1)) AND least(imported.source_end,make_date(imported.year,12,31))
      AND (l.ids IS NULL OR (r.id IS NOT NULL AND r.cases IS NULL)
        OR (r.id IS NULL AND o.status<>'eligible' AND NOT coalesce(${approvedPackRecoverySql()},false)))
      ${importId ? `AND o.import_id=$${params.length}` : ""}
      ${target ? `AND coalesce(o.supplier,o.dc)=$2 AND o.sku=$3 AND ${key}=$4` : ""}
  ), numbered AS (
    SELECT p.*,row_number() OVER(PARTITION BY id ORDER BY purchase_date DESC,observation) rn FROM pending p
  )
  SELECT n.id,n.supplier,n.sku,min(n.name) name,min(n.pack) pack,n.billing,n.product_id AS "productId",
    coalesce(n.ids,'{}') "ingredientIds",coalesce(n.names,'{}') ingredients,count(*)::int count,count(distinct store_id)::int stores,
    min(n.catalog_pack) AS "catalogPack",bool_or(n.unmapped_measurement) AS "unmappedMeasurement",max(purchase_date)::text latest,min(raw_data->>'Pack Quantity') AS "masterCount",min(raw_data->>'Pack Size') AS "masterSize",min(raw_data->>'Pack UOM') AS "masterUnit",
    min(coalesce(nullif(raw_data->>'DC Product UPC',''),nullif(raw_data->>'UPC',''),raw_data->>'Master UPC')) upc,min(raw_data->>'DC Product MPN') mpn,
    array_agg(DISTINCT n.status ORDER BY n.status) reasons,
    f.basis, ARRAY(SELECT DISTINCT prev.cost_pack FROM recipe_catalog.itrade_formats prev WHERE prev.brand_key=$1 AND prev.product_id=n.product_id AND prev.cost_pack IS NOT NULL ORDER BY prev.cost_pack) AS previous,
    jsonb_agg(jsonb_build_object('id',observation,'store',store_id,'date',purchase_date,'qty',cases,'spend',spend,'price',reported_case_price) ORDER BY rn) FILTER(WHERE rn<=5) AS samples
  FROM numbered n LEFT JOIN recipe_catalog.itrade_formats f ON f.brand_key=$1 AND f.product_id=n.product_id AND f.format_key=n.id
  GROUP BY n.id,n.supplier,n.sku,n.billing,n.product_id,n.ids,n.names,f.basis
  ORDER BY (n.ids IS NULL),count(*) DESC,n.supplier,n.sku,n.id`,
    params,
  );
  return rows.rows;
}
export const listPurchaseReviews = () => groups(pool);

export async function getInvoiceReviews(sha?: string) {
  const { rows: invoices } = await pool.query<{
    id: string;
    sha: string;
    name: string;
    through: string;
  }>(
    `SELECT id,source_sha256 AS sha,source_file AS name,source_end::text AS through
     FROM recipe_catalog.purchase_imports WHERE brand_key='mooyah' AND status='active'
       AND (uploaded_by IS NOT NULL OR source_sha256=$1)
     ORDER BY created_at DESC,id DESC`,
    [sha ?? null],
  );
  const invoice = sha ? invoices.find((i) => i.sha === sha) : invoices[0];
  if (!invoice) return { invoices, invoice: null, items: [], ignored: [] };
  const pending = await groups(pool, undefined, invoice.id);
  const classify = await getInvoiceWarningClassifier(
    pool,
    [...new Set(pending.map((p) => p.sku))],
    invoice.id,
  );
  const items = pending.flatMap((p) => {
    if (p.basis && p.basis !== "native") return [];
    const warning = classify(
      p,
      !!p.productId,
      p.catalogPack,
      p.unmappedMeasurement,
    );
    return warning ? [{ ...p, warning }] : [];
  });
  const hidden = await pool.query<{ format_key: string }>(
    "SELECT format_key FROM recipe_catalog.itrade_ignored_invoice_warnings WHERE import_id=$1",
    [invoice.id],
  );
  const ignoredKeys = new Set(hidden.rows.map((r) => r.format_key));
  return {
    invoices,
    invoice,
    items: items.filter((i) => !ignoredKeys.has(i.id)),
    ignored: items.filter((i) => ignoredKeys.has(i.id)),
  };
}

export async function setInvoiceWarningIgnored(
  invoiceSha: string,
  key: string,
  ignored: boolean,
  actor: number,
) {
  const reviews = await getInvoiceReviews(invoiceSha);
  if (
    !reviews.invoice ||
    ![...reviews.items, ...reviews.ignored].some((item) => item.id === key)
  )
    throw new PurchaseReviewError(
      409,
      "This warning is no longer on the invoice. Refresh the list.",
    );
  if (ignored) {
    await pool.query(
      `INSERT INTO recipe_catalog.itrade_ignored_invoice_warnings(import_id,format_key,ignored_by)
      VALUES ($1,$2,$3) ON CONFLICT (import_id,format_key) DO NOTHING`,
      [reviews.invoice.id, key, actor],
    );
  } else {
    await pool.query(
      "DELETE FROM recipe_catalog.itrade_ignored_invoice_warnings WHERE import_id=$1 AND format_key=$2",
      [reviews.invoice.id, key],
    );
  }
  return { ignored };
}

export type FormatAnswer = {
  invoice: string;
  id: string;
  supplier: string;
  sku: string;
  ingredientId?: string;
  unitsPerCase: number;
  size: number;
  unit: string;
  basis: "cases" | "items";
};
export function parseFormatAnswer(
  body: Partial<FormatAnswer> | null,
): FormatAnswer {
  if (
    !body ||
    typeof body.invoice !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.invoice) ||
    typeof body.id !== "string" ||
    !/^[a-f0-9]{32}$/.test(body.id) ||
    typeof body.supplier !== "string" ||
    !body.supplier ||
    typeof body.sku !== "string" ||
    !body.sku ||
    (body.ingredientId !== undefined &&
      (typeof body.ingredientId !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
          body.ingredientId,
        ))) ||
    !Number.isInteger(body.unitsPerCase) ||
    !(body.unitsPerCase! >= 1 && body.unitsPerCase! <= 100000) ||
    typeof body.size !== "number" ||
    !Number.isFinite(body.size) ||
    body.size <= 0 ||
    body.size > 1000000 ||
    body.size < 0.000001 ||
    ![
      "EA",
      "LB",
      "OZ",
      "KG",
      "G",
      "FL OZ",
      "GAL",
      "QT",
      "PT",
      "L",
      "ML",
    ].includes(body.unit ?? "") ||
    !["cases", "items"].includes(body.basis ?? "")
  )
    throw new PurchaseReviewError(
      400,
      "Choose an ingredient if required and enter a valid purchase format.",
    );
  return body as FormatAnswer;
}

export async function approvePurchaseFormat(
  answer: FormatAnswer,
  actor: number,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    for (const scope of ["products", "purchase-history"])
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "recipe_catalog:mooyah:" + scope,
      ]);
    const pack = `${answer.unitsPerCase} x ${answer.size} ${answer.unit}`;
    const {
      rows: [invoice],
    } = await db.query<{ id: string }>(
      `SELECT i.id FROM recipe_catalog.purchase_imports i
       WHERE i.brand_key='mooyah' AND i.status='active' AND i.source_sha256=$1
         AND EXISTS (SELECT 1 FROM recipe_catalog.purchase_observations o
           WHERE o.import_id=i.id AND o.brand_key=i.brand_key AND coalesce(o.supplier,o.dc)=$2 AND o.sku=$3 AND ${key}=$4)
       ORDER BY i.created_at DESC,i.id DESC LIMIT 1`,
      [answer.invoice, answer.supplier, answer.sku, answer.id],
    );
    if (!invoice)
      throw new PurchaseReviewError(
        409,
        "This warning is no longer on the invoice. Refresh the list.",
      );
    const existing = await db.query(
      `SELECT f.basis,f.cost_pack,f.units_per_case,ip.ingredient_id FROM recipe_catalog.itrade_formats f
    JOIN recipe_catalog.products p ON p.id=f.product_id LEFT JOIN recipe_catalog.ingredient_products ip ON ip.product_id=p.id AND ip.mapping_status IN ('accepted','source_match')
    WHERE f.brand_key='mooyah' AND p.supplier=$1 AND p.sku=$2 AND f.format_key=$3`,
      [answer.supplier, answer.sku, answer.id],
    );
    if (
      existing.rows.some(
        (r) =>
          r.basis === answer.basis &&
          r.cost_pack === pack &&
          (!answer.ingredientId || r.ingredient_id === answer.ingredientId),
      )
    ) {
      await db.query("COMMIT");
      return { saved: true };
    }
    const [item] = await groups(db, answer, invoice.id);
    if (!item)
      throw new PurchaseReviewError(
        409,
        "This review has changed. Refresh the queue.",
      );
    if (item.basis && item.basis !== "native")
      throw new PurchaseReviewError(
        409,
        "This format already has a rule. Check the invoice quantity and charge.",
      );
    if (
      item.ingredientIds.length &&
      answer.ingredientId &&
      !item.ingredientIds.includes(answer.ingredientId)
    )
      throw new PurchaseReviewError(
        409,
        "This SKU already has a different ingredient link.",
      );
    const ing = item.ingredientIds[0] ?? answer.ingredientId;
    if (!ing) throw new PurchaseReviewError(400, "Choose an ingredient.");
    const active = await db.query(
      "SELECT i.id FROM recipe_catalog.ingredients i JOIN recipe_catalog.imports s ON s.id=i.source_import_id AND s.status='active' WHERE i.brand_key='mooyah' AND i.id=$1",
      [ing],
    );
    if (!active.rowCount)
      throw new PurchaseReviewError(
        409,
        "The ingredient is no longer available.",
      );
    const pid =
      item.productId ??
      catalogId("mooyah", "supplier_product", item.supplier, item.sku);
    const audit = { reviewedBy: actor, formatKey: item.id };
    const reconcile = await db.query(
      `SELECT count(*)::int AS total,count(recipe_catalog.itrade_case_quantity($5,$6,o.cases,o.spend,o.reported_case_price,o.raw_data->>'Total Weight',NULL))::int AS ok
    FROM recipe_catalog.purchase_observations o JOIN recipe_catalog.purchase_imports i ON i.id=o.import_id AND i.status='active'
    WHERE o.brand_key=$1 AND coalesce(o.supplier,o.dc)=$2 AND o.sku=$3 AND ${key}=$4 AND o.import_id=$7 AND o.cases>0 AND o.spend>0`,
      [
        "mooyah",
        item.supplier,
        item.sku,
        item.id,
        answer.basis,
        answer.unitsPerCase,
        invoice.id,
      ],
    );
    if (!reconcile.rows[0].ok)
      throw new PurchaseReviewError(
        422,
        "The reported quantities and charges do not reconcile with this format. Check the case count and quantity basis.",
      );
    if (!item.productId)
      await db.query(
        "INSERT INTO recipe_catalog.products(id,brand_key,supplier,sku,name,pack,source_data) VALUES($1,'mooyah',$2,$3,$4,$5,$6)",
        [
          pid,
          item.supplier,
          item.sku,
          item.name,
          item.pack,
          JSON.stringify(audit),
        ],
      );
    if (!item.ingredientIds.length) {
      const rejected = await db.query(
        "SELECT 1 FROM recipe_catalog.product_match_reviews WHERE brand_key='mooyah' AND product_id=$1 AND ingredient_id=$2 AND decision='bad'",
        [pid, ing],
      );
      if (rejected.rowCount)
        throw new PurchaseReviewError(
          409,
          "This ingredient link was previously rejected. Revisit that match before using it.",
        );
      await db.query(
        `INSERT INTO recipe_catalog.ingredient_products(brand_key,ingredient_id,product_id,mapping_status,source_data) VALUES('mooyah',$1,$2,'accepted',$3)
    ON CONFLICT(brand_key,ingredient_id,product_id) DO UPDATE SET mapping_status='accepted',source_data=recipe_catalog.ingredient_products.source_data || excluded.source_data,updated_at=now()`,
        [ing, pid, JSON.stringify({ itradeReview: audit })],
      );
    }
    await db.query(
      "UPDATE recipe_catalog.purchase_observations SET product_id=$1 WHERE brand_key='mooyah' AND coalesce(supplier,dc)=$2 AND sku=$3 AND product_id IS NULL",
      [pid, item.supplier, item.sku],
    );
    await db.query(
      `INSERT INTO recipe_catalog.itrade_formats(brand_key,product_id,format_key,basis,units_per_case,cost_pack,reviewed_by)
    VALUES('mooyah',$1,$2,$3,$4,$5,$6) ON CONFLICT(brand_key,product_id,format_key) DO UPDATE SET basis=excluded.basis,units_per_case=excluded.units_per_case,cost_pack=excluded.cost_pack,reviewed_by=excluded.reviewed_by,recorded_at=now() WHERE itrade_formats.basis='native'`,
      [pid, item.id, answer.basis, answer.unitsPerCase, pack, actor],
    );
    await db.query("COMMIT");
    return { saved: true };
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
