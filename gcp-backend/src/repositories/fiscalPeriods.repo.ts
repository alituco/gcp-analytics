import { pool } from "../config/db";

type DbFiscalPeriodRow = {
  fiscal_year: number;
  period_number: number;
  quarter_number: number;
  start_date: string;
  end_date: string;
};

type DateRange = {
  startDate: string;
  endDate: string;
};

export type DailyFlashFiscalBounds = {
  ptd: DateRange;
  lyPtd: DateRange;
  qtd: DateRange;
  lyQtd: DateRange;
  ytd: DateRange;
  lyYtd: DateRange;
};

function parseYmdUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00Z`);
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function shiftWeeks(ymd: string, n: number): string {
  const d = parseYmdUtc(ymd);
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYmd(d);
}

function minYmdList(values: string[]): string {
  let min = values[0] ?? "";
  for (const v of values) {
    if (v < min) min = v;
  }
  return min;
}

function requirePeriod(
  periods: DbFiscalPeriodRow[],
  predicate: (p: DbFiscalPeriodRow) => boolean,
  label: string,
): DbFiscalPeriodRow {
  const found = periods.find(predicate);
  if (!found) {
    throw new Error(`Missing fiscal period row: ${label}`);
  }
  return found;
}

export async function getDailyFlashFiscalBounds(
  brandKey: string,
  asOf: string,
): Promise<DailyFlashFiscalBounds> {
  const { rows: currentRows } = await pool.query<DbFiscalPeriodRow>(
    `
    SELECT fiscal_year, period_number, quarter_number,
           start_date::text AS start_date, end_date::text AS end_date
    FROM fiscal_periods
    WHERE brand_key = $1
      AND $2::date BETWEEN start_date AND end_date
    LIMIT 1
    `,
    [brandKey, asOf],
  );

  const current = currentRows[0];
  if (!current) {
    throw new Error(
      `No fiscal period found for brand=${brandKey} and asOf=${asOf}`,
    );
  }

  const { rows: curYearPeriods } = await pool.query<DbFiscalPeriodRow>(
    `
    SELECT fiscal_year, period_number, quarter_number,
           start_date::text AS start_date, end_date::text AS end_date
    FROM fiscal_periods
    WHERE brand_key = $1
      AND fiscal_year = $2
    ORDER BY period_number
    `,
    [brandKey, current.fiscal_year],
  );

  const curQuarterPeriods = curYearPeriods.filter(
    (p) => p.quarter_number === current.quarter_number,
  );
  if (curQuarterPeriods.length === 0) {
    throw new Error(
      `Missing fiscal quarter rows for quarter=${current.quarter_number}`,
    );
  }

  const curQtdStart = minYmdList(curQuarterPeriods.map((p) => p.start_date));
  const curYtdStart = requirePeriod(
    curYearPeriods,
    (p) => p.period_number === 1,
    `year=${current.fiscal_year} period=1`,
  ).start_date;
  const lyAsOf = shiftWeeks(asOf, -52);

  return {
    ptd: {
      startDate: current.start_date,
      endDate: asOf,
    },
    lyPtd: {
      startDate: shiftWeeks(current.start_date, -52),
      endDate: lyAsOf,
    },
    qtd: {
      startDate: curQtdStart,
      endDate: asOf,
    },
    lyQtd: {
      startDate: shiftWeeks(curQtdStart, -52),
      endDate: lyAsOf,
    },
    ytd: {
      startDate: curYtdStart,
      endDate: asOf,
    },
    lyYtd: {
      startDate: shiftWeeks(curYtdStart, -52),
      endDate: lyAsOf,
    },
  };
}
