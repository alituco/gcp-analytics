import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import { accessFetch } from "@/src/lib/access/client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import {
  analyticsBrandLabel,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import type { Overview, Store } from "./types";
import { CashSplit } from "./CashSplit";
import { splitCategories, splitAmounts } from "./feeTooltip";
import { ChartSkeleton } from "./ChartSkeleton";
import styles from "./CateringOverview.module.css";

const money = (v: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    v,
  );
const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function CateringOverview() {
  const { moduleAccess, checking } =
    useRequireAnalyticsModule("ezcater-overview");
  const [chosenBrand, setChosenBrand] = useState<AnalyticsBrand | null>(null);
  const brand = (
    chosenBrand && moduleAccess.availableBrands.includes(chosenBrand)
      ? chosenBrand
      : moduleAccess.activeBrand
  ) as AnalyticsBrand | null;
  const [availableStores, setAvailableStores] = useState<Store[]>([]);
  const [weekCount, setWeekCount] = useState(8);
  const today = new Date();
  const firstWeek = new Date(today);
  firstWeek.setDate(
    today.getDate() - ((today.getDay() + 6) % 7) - weekCount * 7,
  );
  const start = localDate(firstWeek);
  const lastSunday = new Date(today);
  lastSunday.setDate(today.getDate() - ((today.getDay() + 6) % 7) - 1);
  const end = localDate(lastSunday);
  const [store, setStore] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    setStore("");
    setAvailableStores([]);
  }, [brand]);
  useEffect(() => {
    if (checking || !brand) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    if (!start || !end || start > end) {
      setError("Choose a valid date range.");
      setLoading(false);
      return () => controller.abort();
    }
    const query = new URLSearchParams({ start, end });
    if (store) query.set("storeId", store);
    void accessFetch(`/api/catering/${brand}/overview?${query}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || "Unable to load overview.");
        return body as Overview;
      })
      .then((body) => {
        if (!controller.signal.aborted) {
          setData(body);
          setAvailableStores(body.availableStores);
        }
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [brand, checking, start, end, store, refresh]);
  const current =
    data?.brand === brand && data.start === start && data.end === end
      ? data
      : null;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>ezCater overview</h1>
          <p>{brand ? analyticsBrandLabel(brand) : "Catering"}</p>
        </div>
        <Link href="/app/analytics">← Analytics</Link>
      </header>
      <div className={styles.filters}>
        {moduleAccess.availableBrands.length > 1 && (
          <label>
            Brand
            <select
              value={brand ?? ""}
              onChange={(e) => {
                const next = e.target.value as AnalyticsBrand;
                if (!moduleAccess.availableBrands.includes(next)) return;
                setStore("");
                setChosenBrand(next);
                setSelectedBrand(next);
              }}
            >
              {moduleAccess.availableBrands.map((b) => (
                <option value={b} key={b}>
                  {analyticsBrandLabel(b)}
                </option>
              ))}
            </select>
          </label>
        )}
        <div
          className={styles.rangeToggle}
          role="group"
          aria-label="Weeks shown"
        >
          {[4, 8, 12].map((weeks) => (
            <button
              key={weeks}
              type="button"
              aria-pressed={weekCount === weeks}
              onClick={() => setWeekCount(weeks)}
            >
              {weeks}W
            </button>
          ))}
        </div>
        <label>
          Store
          <select value={store} onChange={(e) => setStore(e.target.value)}>
            <option value="">All accessible stores</option>
            {availableStores.map((s) => (
              <option key={s.id} value={s.id}>
                #{s.store_key} · {s.display_name}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => setRefresh((n) => n + 1)} disabled={loading}>
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {loading && <ChartSkeleton />}
      {!loading && current && (
        <>
          <CashSplit weeks={current.weeks} />
          <p className={styles.note}>
            Completed orders by fulfillment date. {current.excludedOrders ?? 0}{" "}
            cancelled, incomplete, refunded, credited or adjusted orders
            excluded.
          </p>
          {current.totals.orders === 0 && (
            <p className={styles.empty}>
              No imported orders fulfilled in this period. This does not mean
              there were no catering sales.
            </p>
          )}
          <details className={styles.storeDetails}>
            <summary>By store · {current.stores.length} stores</summary>
            <section>
              <h2>By store</h2>
              <div className={styles.scroll}>
                <table>
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th>Orders</th>
                      {splitCategories.map((column) => (
                        <th key={column.label}>{column.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {current.stores.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <strong>{s.display_name}</strong>
                          <small>#{s.store_key}</small>
                        </td>
                        <td>{s.orders}</td>
                        {splitAmounts(s).map((amount, index) => (
                          <td key={splitCategories[index].label}>
                            {money(amount)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </details>
          <footer className={styles.note}>
            Imported, verified store mappings only. Backfills still running may
            leave totals incomplete. Last capture:{" "}
            {current.updatedAt
              ? new Date(current.updatedAt).toLocaleString()
              : "None"}
            .
          </footer>
        </>
      )}
    </main>
  );
}
