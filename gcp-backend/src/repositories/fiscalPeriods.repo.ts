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

function dayOffset(startDate: string, endDate: string): number {
  const start = parseYmdUtc(startDate).getTime();
  const end = parseYmdUtc(endDate).getTime();
  return Math.floor((end - start) / 86_400_000);
}

function addDays(ymd: string, days: number): string {
  const d = parseYmdUtc(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return toYmd(d);
}

function minYmd(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxYmd(values: string[]): string {
  let max = values[0] ?? "";
  for (const v of values) {
    if (v > max) max = v;
  }
  return max;
}

function minYmdList(values: string[]): string {
  let min = values[0] ?? "";
  for (const v of values) {
    if (v < min) min = v;
  }
  return min;
}

function alignLyEndByOffset(
  curStart: string,
  curAsOf: string,
  lyStart: string,
  lyMaxEnd: string,
): string {
  const offset = dayOffset(curStart, curAsOf);
  const lyCandidate = addDays(lyStart, offset);
  return minYmd(lyCandidate, lyMaxEnd);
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

  const lyFiscalYear = current.fiscal_year - 1;

  const { rows: allRows } = await pool.query<DbFiscalPeriodRow>(
    `
    SELECT fiscal_year, period_number, quarter_number,
           start_date::text AS start_date, end_date::text AS end_date
    FROM fiscal_periods
    WHERE brand_key = $1
      AND fiscal_year IN ($2, $3)
    ORDER BY fiscal_year, period_number
    `,
    [brandKey, current.fiscal_year, lyFiscalYear],
  );

  const curYearPeriods = allRows.filter(
    (r) => r.fiscal_year === current.fiscal_year,
  );
  const lyYearPeriods = allRows.filter((r) => r.fiscal_year === lyFiscalYear);

  const lyPeriod = requirePeriod(
    lyYearPeriods,
    (p) => p.period_number === current.period_number,
    `year=${lyFiscalYear} period=${current.period_number}`,
  );

  const curQuarterPeriods = curYearPeriods.filter(
    (p) => p.quarter_number === current.quarter_number,
  );
  const lyQuarterPeriods = lyYearPeriods.filter(
    (p) => p.quarter_number === current.quarter_number,
  );

  if (curQuarterPeriods.length === 0 || lyQuarterPeriods.length === 0) {
    throw new Error(
      `Missing fiscal quarter rows for quarter=${current.quarter_number}`,
    );
  }

  const curQtdStart = minYmdList(curQuarterPeriods.map((p) => p.start_date));
  const lyQtdStart = minYmdList(lyQuarterPeriods.map((p) => p.start_date));
  const lyQtdMaxEnd = maxYmd(lyQuarterPeriods.map((p) => p.end_date));

  const curYtdStart = requirePeriod(
    curYearPeriods,
    (p) => p.period_number === 1,
    `year=${current.fiscal_year} period=1`,
  ).start_date;
  const lyYtdStart = requirePeriod(
    lyYearPeriods,
    (p) => p.period_number === 1,
    `year=${lyFiscalYear} period=1`,
  ).start_date;
  const lyYtdMaxEnd = maxYmd(lyYearPeriods.map((p) => p.end_date));

  return {
    ptd: {
      startDate: current.start_date,
      endDate: asOf,
    },
    lyPtd: {
      startDate: lyPeriod.start_date,
      endDate: alignLyEndByOffset(
        current.start_date,
        asOf,
        lyPeriod.start_date,
        lyPeriod.end_date,
      ),
    },
    qtd: {
      startDate: curQtdStart,
      endDate: asOf,
    },
    lyQtd: {
      startDate: lyQtdStart,
      endDate: alignLyEndByOffset(curQtdStart, asOf, lyQtdStart, lyQtdMaxEnd),
    },
    ytd: {
      startDate: curYtdStart,
      endDate: asOf,
    },
    lyYtd: {
      startDate: lyYtdStart,
      endDate: alignLyEndByOffset(curYtdStart, asOf, lyYtdStart, lyYtdMaxEnd),
    },
  };
}
