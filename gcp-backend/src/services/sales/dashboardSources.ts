import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHandler } from "express";
import { pool } from "../../config/db";

export type SalesBrand = "dunn_brothers" | "rusty_taco" | "mooyah";
export type SalesView = "daily" | "weekly" | "hourly";

type Selection = { brand: SalesBrand; view: SalesView };
const selected = new AsyncLocalStorage<Selection>();

// Jobs, exports and other requests calling the same services stay on their
// original readers. Only the authenticated dashboard routes opt in.
export function useSharedSales(brand: SalesBrand, view: SalesView): boolean {
  const current = selected.getStore();
  return current?.brand === brand && current.view === view;
}

export function withSharedSales<T>(
  brand: SalesBrand,
  view: SalesView,
  work: () => T,
): T {
  return selected.run({ brand, view }, work);
}

async function readSelections(): Promise<Selection[]> {
  try {
    const { rows } = await pool.query<Selection>(
      "SELECT brand_key AS brand, dashboard AS view FROM sales_history.dashboard_sources WHERE enabled",
    );
    return rows;
  } catch (error) {
    // A new environment may not have the optional history schema yet.
    const code = (error as { code?: string }).code;
    if (code !== "42P01" && code !== "3F000") {
      console.warn("[dashboard-sources] Using original sales readers", code);
    }
    return [];
  }
}

// Coalesce parallel panel requests. No sales data or authorization is cached.
let snapshot: { expires: number; rows: Promise<Selection[]> } | undefined;
export function dashboardSource(
  brand: SalesBrand,
  view: SalesView,
): RequestHandler {
  return async (_req, _res, next) => {
    const now = Date.now();
    if (!snapshot || now >= snapshot.expires) {
      snapshot = { expires: now + 10_000, rows: readSelections() };
    }
    const rows = await snapshot.rows;
    if (rows.some((row) => row.brand === brand && row.view === view)) {
      return withSharedSales(brand, view, next);
    }
    return next();
  };
}
