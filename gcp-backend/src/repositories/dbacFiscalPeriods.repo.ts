import { pool } from "../config/db";
import type { PoolClient } from "pg";
import { BRAND, TIMEZONE } from "../services/dbacSales/filters";
import type { FiscalPeriod } from "../services/dbacSales/fiscalPeriods";

// Use the existing brand calendar without changing the DSR's comparison policy.
export async function readDbacFiscalPeriods(
  client: Pick<PoolClient, "query"> = pool,
): Promise<FiscalPeriod[]> {
  const { rows } = await client.query<{
    year: number;
    number: number;
    start: string;
    end: string;
  }>(
    `SELECT fiscal_year AS year,period_number AS number,start_date::text AS start,end_date::text AS end
     FROM public.fiscal_periods WHERE brand_key=$1 ORDER BY fiscal_year,period_number`,
    [BRAND],
  );
  const keys = new Set<string>();
  let lastEnd = "";
  return rows.map((row) => {
    const key = `${row.year}-P${row.number}`;
    if (keys.has(key) || row.start > row.end || row.start <= lastEnd)
      throw Object.assign(
        new Error("The fiscal calendar has conflicting periods."),
        { status: 503 },
      );
    keys.add(key);
    lastEnd = row.end;
    return { ...row, key };
  });
}

export async function getDbacFiscalPeriods() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    periods: await readDbacFiscalPeriods(),
    today: `${part("year")}-${part("month")}-${part("day")}`,
  };
}
