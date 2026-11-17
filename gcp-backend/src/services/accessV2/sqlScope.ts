import type { Pool, QueryResult, QueryResultRow } from "pg";
import { getAccessExecution, getAccessScope } from "./runtime";
import { isBusinessDate } from "./scope";

const PARAMETER = "__access_v2_windows__";
type StoreIdentity = "id" | "number" | "key";
type Columns = {
  store: string;
  identity?: StoreIdentity;
  /** Omit only for roster metadata; never for dated facts. */
  date?: string;
  /** For preaggregated facts: require the ENTIRE period, not an overlap. */
  endDateExclusive?: string;
};
type WindowRow = {
  store_id: number;
  store_number: number | null;
  store_key: string;
  start_date: string | null;
  end_date: string | null;
};

function windows(brand: string): WindowRow[] | undefined {
  const scope = getAccessScope(brand);
  if (!scope) return undefined;
  const execution = getAccessExecution()!;
  const stores = new Map(
    execution.loaded.stores
      .filter((s) => s.brandKey === brand)
      .map((s) => [s.storeId, s]),
  );
  return scope.windows.map((window) => {
    const store = stores.get(window.storeId);
    if (
      !store ||
      !Number.isSafeInteger(store.storeId) ||
      store.storeId <= 0 ||
      (window.startDate !== null && !isBusinessDate(window.startDate)) ||
      (window.endDateExclusive !== null &&
        !isBusinessDate(window.endDateExclusive)) ||
      (window.startDate !== null &&
        window.endDateExclusive !== null &&
        window.startDate >= window.endDateExclusive)
    )
      throw new Error("Invalid authorized SQL scope");
    const number = /^\d+$/.test(store.storeKey) ? Number(store.storeKey) : null;
    return {
      store_id: store.storeId,
      store_number:
        number !== null && Number.isSafeInteger(number) && number > 0
          ? number
          : null,
      store_key: store.storeKey,
      start_date: window.startDate,
      end_date: window.endDateExclusive,
    };
  });
}

function requireUnambiguousNumbers(
  brand: string,
  rows: readonly WindowRow[],
): void {
  const allowedNumbers = new Set(rows.map((row) => row.store_number));
  const owners = new Map<number, number>();
  for (const store of getAccessExecution()!.loaded.stores) {
    if (store.brandKey !== brand || !/^\d+$/.test(store.storeKey)) continue;
    const number = Number(store.storeKey);
    if (!allowedNumbers.has(number)) continue;
    const other = owners.get(number);
    if (other !== undefined && other !== store.storeId)
      throw new Error("Ambiguous numeric store identity in authorized source");
    owners.set(number, store.storeId);
  }
}

/** Expressions are authored at SQL call sites, never supplied by an HTTP input. */
function expression(value: string): string {
  if (
    !/^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?(?:\s*\+\s*[0-9]+)?$/.test(
      value,
    )
  )
    throw new Error("Invalid scope column expression");
  return value;
}

export function postgresAccessPredicate(columns: Columns): string {
  if (!getAccessExecution()) return "TRUE";
  const store = expression(columns.store);
  const field =
    columns.identity === "number"
      ? "store_number"
      : columns.identity === "key"
        ? "store_key"
        : "store_id";
  const date =
    columns.date === undefined ? undefined : expression(columns.date);
  const end =
    columns.endDateExclusive === undefined
      ? undefined
      : expression(columns.endDateExclusive);
  if (end && !date) throw new Error("Period scope requires its start date");
  return `EXISTS (
    SELECT 1 FROM jsonb_to_recordset(${PARAMETER}::jsonb)
      AS access_window(store_id bigint, store_number bigint, store_key text, start_date date, end_date date)
    WHERE access_window.${field} = ${store}
      ${
        date
          ? `AND (access_window.start_date IS NULL OR ${date} >= access_window.start_date)
      AND (access_window.end_date IS NULL OR ${end ? `(${end}) <=` : `${date} <`} access_window.end_date)`
          : ""
      }
  )`;
}

/** Explicit markers only: this does not discover/rewrite table names or WHERE clauses. */
export function compileScopedPostgresQuery(
  brand: string,
  sql: string,
  values: readonly unknown[] = [],
): { text: string; values: unknown[] } {
  if (!getAccessExecution()) {
    if (sql.includes(PARAMETER)) throw new Error("Unbound access scope marker");
    return { text: sql, values: [...values] };
  }
  const rows = windows(brand)!;
  if (!sql.includes(PARAMETER))
    throw new Error("Scoped query is missing its source predicate");
  if (sql.includes("access_window.store_number"))
    requireUnambiguousNumbers(brand, rows);
  return {
    text: sql.replaceAll(PARAMETER, `$${values.length + 1}`),
    values: [...values, JSON.stringify(rows)],
  };
}

export async function queryWithAccessScope<
  R extends QueryResultRow = QueryResultRow,
>(
  db: Pick<Pool, "query">,
  brand: string,
  sql: string,
  values: readonly unknown[] = [],
): Promise<QueryResult<R>> {
  const query = compileScopedPostgresQuery(brand, sql, values);
  return db.query<R>(query.text, query.values);
}

/** Athena receives no user-supplied literal: numeric IDs and ISO dates are
 * revalidated from the server-owned scope. Text keys are SQL-escaped. */
export function athenaAccessPredicate(brand: string, columns: Columns): string {
  const rows = windows(brand);
  if (!rows) return "TRUE";
  if (columns.identity === "number") requireUnambiguousNumbers(brand, rows);
  const store = expression(columns.store);
  const athenaDate = (value: string): string => {
    const checked = expression(value);
    const offset = /^([a-zA-Z_][a-zA-Z0-9_.]*)\s*\+\s*([0-9]+)$/.exec(checked);
    return offset ? `date_add('day', ${offset[2]}, ${offset[1]})` : checked;
  };
  const date =
    columns.date === undefined ? undefined : athenaDate(columns.date);
  const end =
    columns.endDateExclusive === undefined
      ? undefined
      : athenaDate(columns.endDateExclusive);
  if (end && !date) throw new Error("Period scope requires its start date");
  const clauses = rows.flatMap((row) => {
    const id =
      columns.identity === "number"
        ? row.store_number
        : columns.identity === "key"
          ? `'${row.store_key.replaceAll("'", "''")}'`
          : row.store_id;
    if (id === null) return [];
    return [
      `(${store} = ${id}${date && row.start_date ? ` AND ${date} >= DATE '${row.start_date}'` : ""}${date && row.end_date ? ` AND ${end ? `(${end}) <=` : `${date} <`} DATE '${row.end_date}'` : ""})`,
    ];
  });
  return clauses.length ? `(${clauses.join(" OR ")})` : "FALSE";
}

export function accessScopeCacheKey(brand: string): string {
  return getAccessScope(brand)?.fingerprint ?? "legacy";
}
