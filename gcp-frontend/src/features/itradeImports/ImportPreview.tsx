import { useState } from "react";

import styles from "./ItradeImports.module.css";

type PricingException = {
  supplier: string;
  sku: string;
  name: string;
  rowCount: number;
  reasons: { status: string; rowCount: number }[];
  caseUpcs?: string[];
};

export type ImportResult = {
  status: "preview" | "already_imported" | "imported";
  sha256: string;
  invoiceSha?: string;
  newRows: number;
  matchedRows: number;
  eligibleCount: number;
  excludedCount: number;
  errorCount: number;
  rowCount: number;
  storeCount: number;
  sourceStart: string | null;
  sourceEnd: string | null;
  issues: string[];
  pricingExceptions: PricingException[];
  invoiceWarnings?: {
    supplier: string;
    sku: string;
    name: string;
    warning: string;
  }[];
  canImport: boolean;
};

const reasons: Record<string, string> = {
  identity_conflict: "Conflicting product identifiers",
  pack_unverified: "Unverified pack size",
  pack_mismatch:
    "Invoice format differs from the catalog or approved purchase format",
  unmatched_product: "No matching catalog product",
  unsupported_billing_unit: "Unsupported billing unit",
  price_not_reconciled: "Price and purchase total disagree",
  invalid_amount: "Invalid purchase amount",
  credit: "Credit",
  zero_quantity: "Zero quantity",
  zero_spend: "Zero spend",
};
const number = new Intl.NumberFormat("en-US");
const pageSize = 15;

function PricingExceptions({ products }: { products: PricingException[] }) {
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const available = new Set(
    products.flatMap((product) =>
      product.reasons.map((reason) => reason.status),
    ),
  );
  const filtered = filter
    ? products.filter((product) =>
        product.reasons.some((reason) => reason.status === filter),
      )
    : products;
  return (
    <details className={styles.reviewDetails}>
      <summary>
        View pricing exceptions · {number.format(products.length)}{" "}
        {products.length === 1 ? "product" : "products"}
      </summary>
      <label className={styles.filter}>
        Reason
        <select
          className="form-select"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setLimit(pageSize);
          }}
        >
          <option value="">All reasons</option>
          {Object.entries(reasons)
            .filter(([status]) => available.has(status))
            .map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
        </select>
      </label>
      <ul className={styles.productList}>
        {filtered.slice(0, limit).map((product) => (
          <li key={JSON.stringify([product.supplier, product.sku])}>
            <strong>{product.name || product.sku}</strong>
            <small>
              {product.supplier} · SKU {product.sku}
            </small>
            {product.reasons.map((reason) => (
              <div key={reason.status}>
                {reasons[reason.status] ?? reason.status} ·{" "}
                {number.format(reason.rowCount)}{" "}
                {reason.rowCount === 1 ? "row" : "rows"}
              </div>
            ))}
            {!!product.caseUpcs?.length && (
              <small>Case UPCs · {product.caseUpcs.join(", ")}</small>
            )}
          </li>
        ))}
      </ul>
      {filtered.length > limit && (
        <button
          type="button"
          className="btn btn-outline-primary btn-sm"
          onClick={() => setLimit(limit + pageSize)}
        >
          Show more products
        </button>
      )}
    </details>
  );
}

export function ImportPreview({
  result,
  filename,
  importing,
  busy,
  onImport,
}: {
  result: ImportResult;
  filename: string;
  importing: boolean;
  busy: boolean;
  onImport: () => void;
}) {
  const imported = result.status === "imported";
  const blocked = result.errorCount > 0;
  const errors = result.issues ?? [];
  const title =
    result.status === "already_imported"
      ? "File already imported"
      : imported
        ? "Import complete"
        : "Import preview";
  return (
    <section className={styles.panel} aria-labelledby="preview-title">
      <h2 id="preview-title">{title}</h2>
      <p className={styles.fileDetails}>
        {filename} · {number.format(result.rowCount)} rows ·{" "}
        {number.format(result.storeCount)} stores
        {result.sourceStart && result.sourceEnd && (
          <>
            {" "}
            · {result.sourceStart} – {result.sourceEnd}
          </>
        )}
      </p>
      <dl className={styles.counts}>
        <div>
          <dt>{imported ? "Purchases added" : "New purchases"}</dt>
          <dd>{number.format(result.newRows)}</dd>
        </div>
        <div>
          <dt>Already imported</dt>
          <dd>{number.format(result.matchedRows)}</dd>
        </div>
        <div>
          <dt>New purchases eligible for pricing</dt>
          <dd>{number.format(result.eligibleCount)}</dd>
        </div>
      </dl>
      {blocked && (
        <div role="alert" className={styles.issues}>
          <strong>
            Import blocked · {number.format(result.errorCount)} file{" "}
            {result.errorCount === 1 ? "issue" : "issues"}
          </strong>
          <ul>
            {errors.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
          {result.errorCount > errors.length && (
            <small>Showing the first {errors.length} issues.</small>
          )}
        </div>
      )}
      {result.excludedCount > 0 && (
        <p>
          {number.format(result.excludedCount)} new purchase{" "}
          {result.excludedCount === 1 ? "row is" : "rows are"} excluded from
          recipe pricing.
          {!blocked &&
            (imported
              ? " These purchases are saved."
              : " Importing saves these purchases for your records.")}
        </p>
      )}
      {result.status === "preview" && !!result.invoiceWarnings?.length && (
        <details className={styles.reviewDetails} open>
          <summary>Invoice warnings · {result.invoiceWarnings.length}</summary>
          <ul>
            {result.invoiceWarnings.map((row) => (
              <li key={JSON.stringify([row.supplier, row.sku, row.warning])}>
                <strong>{row.warning}</strong> · {row.name} · {row.supplier}{" "}
                {row.sku}
              </li>
            ))}
          </ul>
          <small>
            You can import this file and review the warnings afterward.
          </small>
        </details>
      )}
      {result.status === "preview" && result.canImport && !blocked && (
        <button
          className={"btn btn-primary " + styles.importButton}
          type="button"
          onClick={onImport}
          disabled={busy}
        >
          {importing
            ? "Importing…"
            : "Import " +
              number.format(result.newRows) +
              (result.newRows === 1 ? " purchase" : " purchases")}
        </button>
      )}
      {result.status === "preview" && !result.canImport && !blocked && (
        <p>This file has no new purchases.</p>
      )}
      {!!result.pricingExceptions?.length && (
        <PricingExceptions products={result.pricingExceptions} />
      )}
    </section>
  );
}
