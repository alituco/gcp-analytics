import { pool } from "../config/db";

type PurchaseWeek = {
  weekStart: string;
  weekEnd: string;
  rowCount: number;
  dayCount: number;
};

export async function getItradeCoverage() {
  const { rows } = await pool.query<PurchaseWeek & { asOf: string }>(`
    WITH calendar AS (
      SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')::date AS today
    ), weeks AS (
      SELECT today,
             date_trunc('week', today::timestamp)::date - 7 * n AS week_start
      FROM calendar CROSS JOIN generate_series(0, 11) AS offsets(n)
    ), purchases AS (
      SELECT date_trunc('week', o.purchase_date::timestamp)::date AS week_start,
             count(*)::integer AS row_count,
             count(DISTINCT o.purchase_date)::integer AS day_count
      FROM recipe_catalog.purchase_observations o
      JOIN recipe_catalog.purchase_imports i
        ON i.id = o.import_id AND i.brand_key = o.brand_key
      WHERE o.brand_key = 'mooyah' AND i.status = 'active'
        AND o.purchase_date BETWEEN (SELECT min(week_start) FROM weeks)
                                AND (SELECT today FROM calendar)
      GROUP BY 1
    )
    SELECT to_char(w.today, 'YYYY-MM-DD') AS "asOf",
           to_char(w.week_start, 'YYYY-MM-DD') AS "weekStart",
           to_char(w.week_start + 6, 'YYYY-MM-DD') AS "weekEnd",
           coalesce(p.row_count, 0) AS "rowCount",
           coalesce(p.day_count, 0) AS "dayCount"
    FROM weeks w LEFT JOIN purchases p USING (week_start)
    ORDER BY w.week_start
  `);
  return {
    asOf: rows[0]!.asOf,
    weeks: rows.map(({ weekStart, weekEnd, rowCount, dayCount }) => ({
      weekStart,
      weekEnd,
      rowCount,
      dayCount,
    })),
  };
}
