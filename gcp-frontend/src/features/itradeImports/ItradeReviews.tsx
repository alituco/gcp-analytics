import { useCallback, useEffect, useState } from "react";
import panelStyles from "./ItradeImports.module.css";
import { withBase } from "@/src/lib/api/client";
import { notifyPricingChange } from "../recipeCatalog/pricingRevision";
import { getRecipeEditorOptions } from "../recipeCatalog/recipeEditorApi";
import { businessDate } from "../recipeCatalog/recipeEditorDisplay";
import styles from "./ItradeReviews.module.css";

type Item = {
  id: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  billing: string;
  ingredients: string[];
  warning: "New SKU" | "Measurement changed";
  count: number;
  stores: number;
  masterCount: string | null;
  masterSize: string | null;
  masterUnit: string | null;
  mpn: string | null;
  upc: string | null;
  reasons: string[];
  previous: string[];
  basis: string | null;
  samples: {
    id: string;
    store: string;
    date: string;
    qty: number;
    spend: number;
    price: number | null;
  }[];
};
const url = withBase("/api/admin/itrade/reviews");
const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

const reasonLabels: Record<string, string> = {
  identity_conflict:
    "Different product identifiers appear on invoices for this SKU.",
  pack_mismatch:
    "The invoice format differs from the catalog or an approved purchase format.",
  pack_unverified: "The invoice or catalog pack needs confirmation.",
  unsupported_billing_unit:
    "The invoice uses a billing unit that needs a conversion.",
  price_not_reconciled:
    "The reported price and quantity need checking against the charge.",
};
const units = [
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
];
function defaultPack(item: Item) {
  const match = item.pack?.match(/^\s*(\d+)\s*x\s*([\d.]+)\s*([A-Z ]+)$/i);
  const aliases: Record<string, string> = {
    GL: "GAL",
    GA: "GAL",
    FO: "FL OZ",
    FLOZ: "FL OZ",
    LT: "L",
    LTR: "L",
    CT: "EA",
  };
  const raw = match?.[3]?.trim().toUpperCase() ?? "";
  const unit = aliases[raw] ?? raw;
  return {
    count:
      Number(item.masterCount) > 0 &&
      Number(match?.[1]) !== Number(item.masterCount)
        ? ""
        : (match?.[1] ?? ""),
    size: match?.[2] ?? "",
    unit: units.includes(unit) ? unit : "",
  };
}
async function responseJson(res: Response) {
  const data = await res.json();
  if (!res.ok)
    throw new Error(data.error ?? "Could not load the purchase review.");
  return data;
}

function Review({
  invoice,
  item,
  choices,
  onSaved,
}: {
  invoice: string;
  item: Item;
  choices: { id: string; name: string }[];
  onSaved: (name: string) => void;
}) {
  const initial = defaultPack(item),
    [count, setCount] = useState(initial.count),
    [size, setSize] = useState(initial.size),
    [unit, setUnit] = useState(initial.unit);
  const [basis, setBasis] = useState(item.billing === "CS" ? "cases" : ""),
    [ingredient, setIngredient] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const locked = !!item.basis && item.basis !== "native";
  const valid =
    (!!ingredient || item.ingredients.length > 0) &&
    Number.isInteger(Number(count)) &&
    Number(count) > 0 &&
    Number(size) > 0 &&
    unit &&
    basis;
  async function approve() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      await responseJson(
        await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            invoice,
            id: item.id,
            supplier: item.supplier,
            sku: item.sku,
            ingredientId: ingredient || undefined,
            unitsPerCase: Number(count),
            size: Number(size),
            unit,
            basis,
          }),
        }),
      );
      notifyPricingChange();
      onSaved(item.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this review.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header>
        <small>{item.warning}</small>
        <h2>{item.name}</h2>
        <p>
          {item.supplier} · SKU {item.sku}
        </p>
      </header>
      <dl className={styles.meta}>
        <div>
          <dt>Invoice pack</dt>
          <dd>{item.pack || "Missing"}</dd>
        </div>
        <div>
          <dt>Billed by</dt>
          <dd>{item.billing || "Unknown"}</dd>
        </div>
        {item.ingredients.length > 0 && (
          <div>
            <dt>Linked ingredient</dt>
            <dd>{item.ingredients.join(", ")}</dd>
          </div>
        )}
      </dl>
      {(item.upc ||
        item.mpn ||
        item.masterCount ||
        item.reasons.some((r) => reasonLabels[r])) && (
        <details>
          <summary>Invoice details</summary>
          {item.reasons
            .filter((r) => reasonLabels[r])
            .map((r) => (
              <p key={r}>{reasonLabels[r]}</p>
            ))}
          {item.masterCount && (
            <p>
              Master pack:{" "}
              {[item.masterCount, "×", item.masterSize, item.masterUnit]
                .filter(Boolean)
                .join(" ")}
            </p>
          )}
          {item.upc && <p>UPC: {item.upc}</p>}
          {item.mpn && <p>Manufacturer part number: {item.mpn}</p>}
        </details>
      )}
      <h3>
        {item.count.toLocaleString()}{" "}
        {item.count === 1 ? "purchase" : "purchases"} · {item.stores}{" "}
        {item.stores === 1 ? "store" : "stores"}
      </h3>
      {item.count > item.samples.length && (
        <small>Latest {item.samples.length} shown</small>
      )}
      <div className={styles.tableWrap}>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Store</th>
              <th>Reported qty</th>
              <th>Avg case price¹</th>
              <th>Spend</th>
            </tr>
          </thead>
          <tbody>
            {item.samples.map((p) => (
              <tr key={p.id}>
                <td>{p.date}</td>
                <td>{p.store.split(":")[0]}</td>
                <td>{p.qty}</td>
                <td>{p.price === null ? "—" : money.format(p.price)}</td>
                <td>{money.format(p.spend)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>¹ As labeled in the iTrade export.</small>
      {locked ? (
        <div className={styles.decision}>
          <h3>Check the source purchase</h3>
          <p>
            This format is approved. The reported quantity or charge does not
            reconcile. These purchases are waiting for corrected evidence.
          </p>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void approve();
          }}
        >
          <div className={styles.decision}>
            {!item.ingredients.length && (
              <>
                <label htmlFor="itrade-ingredient">
                  Which ingredient is this?
                </label>
                <select
                  id="itrade-ingredient"
                  required
                  value={ingredient}
                  onChange={(e) => setIngredient(e.target.value)}
                >
                  <option value="">Choose an ingredient</option>
                  {choices.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </>
            )}
            <h3>Confirm the purchase format</h3>
            {!!item.previous.length && (
              <p>Previously approved packs: {item.previous.join(", ")}.</p>
            )}
            <div className={styles.packFields}>
              <label>
                Units per case
                <input
                  required
                  type="number"
                  min="1"
                  max="100000"
                  step="1"
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>
              <label>
                Size of one unit
                <input
                  required
                  type="number"
                  min="0.000001"
                  max="1000000"
                  step="any"
                  value={size}
                  onChange={(e) => setSize(e.target.value)}
                />
              </label>
              <label>
                Unit
                <select
                  required
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                >
                  <option value="">Choose</option>
                  {units.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
            </div>
            <label htmlFor="itrade-qty">
              What does the reported quantity count?
            </label>
            <select
              id="itrade-qty"
              value={basis}
              required
              onChange={(e) => setBasis(e.target.value)}
            >
              <option value="">Choose a quantity basis</option>
              <option value="cases">
                Cases (including fractions of a case)
              </option>
              <option value="items">Individual units</option>
            </select>
            {Number(size) > 0 && Number(count) > 0 && unit && (
              <strong className={styles.equivalent}>
                1 case ={" "}
                {(Number(count) * Number(size)).toLocaleString(undefined, {
                  maximumFractionDigits: 6,
                })}{" "}
                {unit.toLowerCase()}
              </strong>
            )}
            <p>
              Applies to matching purchases now and on future imports. Each
              store uses its own purchase price.
            </p>
          </div>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button className={styles.approve} disabled={!valid || busy}>
              {busy
                ? "Saving…"
                : item.ingredients.length
                  ? "Approve format"
                  : "Approve ingredient and format"}
            </button>
          </footer>
        </form>
      )}
    </>
  );
}

type Invoice = { sha: string; name: string; through: string };
export default function ItradeReviews({
  importedSha,
}: {
  importedSha?: string;
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [file, setFile] = useState(importedSha ?? "");
  const [active, setActive] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [ignored, setIgnored] = useState<Item[]>([]);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState("");
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((n) => n + 1), []);
  const item = items.find((row) => row.id === selected);
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError("");
    fetch(file ? url + "?invoice=" + encodeURIComponent(file) : url, {
      signal: ac.signal,
    })
      .then(responseJson)
      .then((data) => {
        if (ac.signal.aborted) return;
        setItems(data.items);
        setIgnored(data.ignored);
        setInvoices(data.invoices);
        setActive(data.invoice?.sha ?? "");
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [file, version]);
  useEffect(() => {
    if (!item || item.ingredients.length || choices.length) return;
    const ac = new AbortController();
    getRecipeEditorOptions(businessDate(), ac.signal)
      .then((data) => {
        if (!ac.signal.aborted) setChoices(data.ingredients);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [item, choices.length, version]);
  async function changeVisibility(row: Item, hide: boolean) {
    setSaving(true);
    setNotice("");
    try {
      await responseJson(
        await fetch(url + "/visibility", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ invoice: active, id: row.id, ignored: hide }),
        }),
      );
      setSelected("");
      setNotice(
        `${hide ? "Ignored" : "Restored"} ${row.name} on this invoice.`,
      );
      retry();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update this warning.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className={panelStyles.panel} aria-labelledby="invoice-warnings">
      <h2 id="invoice-warnings">Invoice warnings</h2>
      {!!invoices.length && (
        <label className={panelStyles.filter}>
          Invoice file
          <select
            className="form-select"
            value={active}
            disabled={saving || loading}
            onChange={(e) => {
              setFile(e.target.value);
              setActive(e.target.value);
              setSelected("");
              setNotice("");
            }}
          >
            {invoices.map((invoice) => (
              <option key={invoice.sha} value={invoice.sha}>
                {invoice.name} · through {invoice.through}
              </option>
            ))}
          </select>
        </label>
      )}
      {notice && <p role="status">{notice}</p>}
      {error ? (
        <p role="alert">
          {error} <button onClick={retry}>Retry</button>
        </p>
      ) : loading ? (
        <p role="status">Checking invoice…</p>
      ) : items.length ? (
        <ul className={panelStyles.productList}>
          {items.map((row) => (
            <li key={row.id}>
              <strong>{row.name}</strong>
              <small>
                {row.warning} · {row.supplier} · SKU {row.sku} ·{" "}
                {row.pack || "Pack unspecified"} · {row.billing}
              </small>
              <button
                className="btn btn-outline-warning btn-sm"
                type="button"
                aria-expanded={selected === row.id}
                onClick={() => {
                  setSelected(selected === row.id ? "" : row.id);
                  setNotice("");
                }}
              >
                {selected === row.id ? "Close" : "Review"}
              </button>
              <button
                className="btn btn-link btn-sm"
                type="button"
                disabled={saving}
                onClick={() => void changeVisibility(row, true)}
              >
                Ignore
              </button>
              {selected === row.id && (
                <div className={styles.detail}>
                  <Review
                    key={row.id}
                    invoice={active}
                    item={row}
                    choices={choices}
                    onSaved={(name) => {
                      setNotice(`Saved the purchase format for ${name}.`);
                      setSelected("");
                      retry();
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {active
            ? "No SKU warnings for this invoice."
            : "No invoice warnings to review."}
        </p>
      )}
      {!loading && !error && ignored.length > 0 && (
        <details className={panelStyles.reviewDetails}>
          <summary>Ignored ({ignored.length})</summary>
          <ul className={panelStyles.productList}>
            {ignored.map((row) => (
              <li key={row.id}>
                <strong>{row.name}</strong>
                <small>
                  {row.warning} · {row.supplier} · SKU {row.sku} ·{" "}
                  {row.pack || "Pack unspecified"} · {row.billing}
                </small>
                <button
                  className="btn btn-link btn-sm"
                  type="button"
                  disabled={saving}
                  onClick={() => void changeVisibility(row, false)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
