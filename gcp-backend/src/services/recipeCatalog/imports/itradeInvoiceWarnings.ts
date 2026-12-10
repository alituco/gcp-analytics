import type { PoolClient } from "pg";
import { canonicalNumber, purchasePackKey } from "./importPurchaseHistory";

export type InvoiceFormat = {
  supplier: string;
  sku: string;
  pack: string | null;
  billing: string;
  masterCount: string | null;
  masterSize: string | null;
  masterUnit: string | null;
};
export type InvoiceWarning = "New SKU" | "Measurement changed";

function text(value: string | null) {
  const normalized = (value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  return /^\d+(?:\.\d+)?$/.test(normalized)
    ? canonicalNumber(normalized)
    : normalized;
}
function fields(row: InvoiceFormat) {
  return [
    purchasePackKey(row.pack) ?? text(row.pack),
    text(row.billing),
    text(row.masterCount),
    text(row.masterSize),
    text(row.masterUnit),
  ];
}
const identity = (row: InvoiceFormat) =>
  JSON.stringify([row.supplier, row.sku]);

export function invoiceWarningClassifier(prior: InvoiceFormat[]) {
  const known = new Map<string, string[][]>();
  for (const row of prior) {
    const key = identity(row);
    if (!known.has(key)) known.set(key, []);
    known.get(key)!.push(fields(row));
  }
  return (
    row: InvoiceFormat,
    productKnown: boolean,
    catalogPack: string | null,
    unmappedMeasurement: boolean,
  ): InvoiceWarning | null => {
    const previous = known.get(identity(row));
    if (!previous && !productKnown) return "New SKU";
    if (!unmappedMeasurement) return null;
    const current = fields(row);
    // Missing metadata alone does not establish a measurement change.
    const differs = (old: string[]) =>
      old.some((v, i) => v && current[i] && v !== current[i]);
    const comparison = previous ?? [
      [purchasePackKey(catalogPack) ?? text(catalogPack), "CS", "", "", ""],
    ];
    return comparison.every(differs) ? "Measurement changed" : null;
  };
}

export async function getInvoiceWarningClassifier(
  db: Pick<PoolClient, "query">,
  skus: string[],
  importId?: string,
) {
  if (!skus.length) return invoiceWarningClassifier([]);
  const { rows } = await db.query<InvoiceFormat>(
    `SELECT DISTINCT coalesce(o.supplier,o.dc) supplier,o.sku,o.pack,o.order_uom billing,
       o.raw_data->>'Pack Quantity' AS "masterCount",o.raw_data->>'Pack Size' AS "masterSize",
       o.raw_data->>'Pack UOM' AS "masterUnit"
     FROM recipe_catalog.purchase_observations o JOIN recipe_catalog.purchase_imports i ON i.id=o.import_id AND i.brand_key=o.brand_key
     WHERE i.brand_key='mooyah' AND i.status='active' AND o.sku=ANY($1::text[]) AND o.spend>0 AND o.cases>0
       ${importId ? "AND (i.created_at,i.id)<(SELECT created_at,id FROM recipe_catalog.purchase_imports WHERE id=$2)" : ""}`,
    importId ? [skus, importId] : [skus],
  );
  return invoiceWarningClassifier(rows);
}
