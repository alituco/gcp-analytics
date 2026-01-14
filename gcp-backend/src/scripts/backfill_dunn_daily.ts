import "dotenv/config";
import { Pool } from "pg";
import "dotenv/config";
import {
  AthenaClient,
  StartQueryExecutionCommand,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
} from "@aws-sdk/client-athena";

const REQUIRED_ENVS = [
  "DATABASE_URL",
  "AWS_REGION",
  "ATHENA_DATABASE",
  "ATHENA_OUTPUT_S3",
] as const;
for (const k of REQUIRED_ENVS) {
  if (!process.env[k]) throw new Error(`Missing env var: ${k}`);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL!,
  ssl: { rejectUnauthorized: false },
  max: 5,
});

const athena = new AthenaClient({ region: process.env.AWS_REGION! });

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function toNum(v: string) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}
function toInt(v: string) {
  const x = parseInt(v, 10);
  return Number.isFinite(x) ? x : 0;
}

async function runAthenaQuery(sql: string): Promise<Record<string, string>[]> {
  const start = await athena.send(
    new StartQueryExecutionCommand({
      QueryString: sql,
      WorkGroup: process.env.ATHENA_WORKGROUP ?? "primary",
      QueryExecutionContext: { Database: process.env.ATHENA_DATABASE! },
      ResultConfiguration: { OutputLocation: process.env.ATHENA_OUTPUT_S3! },
    }),
  );

  const qid = start.QueryExecutionId;
  if (!qid) throw new Error("Athena did not return QueryExecutionId");

  // Poll until done
  for (let i = 0; i < 300; i++) {
    const exec = await athena.send(
      new GetQueryExecutionCommand({ QueryExecutionId: qid }),
    );
    const state = exec.QueryExecution?.Status?.State;

    if (state === "SUCCEEDED") break;
    if (state === "FAILED" || state === "CANCELLED") {
      throw new Error(
        `Athena ${state}: ${exec.QueryExecution?.Status?.StateChangeReason ?? "Unknown"}`,
      );
    }
    await sleep(1000);
  }

  // Fetch results (paginated)
  const out: Record<string, string>[] = [];
  let nextToken: string | undefined;
  let columns: string[] | null = null;

  do {
    const res = await athena.send(
      new GetQueryResultsCommand({
        QueryExecutionId: qid,
        NextToken: nextToken,
        MaxResults: 1000,
      }),
    );

    const rows = res.ResultSet?.Rows ?? [];

    if (!columns) {
      // header row first
      columns = rows[0]?.Data?.map((d) => d.VarCharValue ?? "") ?? [];
      for (const row of rows.slice(1)) out.push(rowToObj(columns, row));
    } else {
      for (const row of rows) out.push(rowToObj(columns, row));
    }

    nextToken = res.NextToken;
  } while (nextToken);

  return out;
}

type AthenaCell = { VarCharValue?: string };
type AthenaRow = { Data?: AthenaCell[] };

function rowToObj(columns: string[], row: AthenaRow): Record<string, string> {
  const data = row.Data ?? [];
  const obj: Record<string, string> = {};
  for (let i = 0; i < columns.length; i++) {
    obj[columns[i]] = data[i]?.VarCharValue ?? "";
  }
  return obj;
}

type MetricRow = {
  brand: string;
  store_name: string;
  day: string; // YYYY-MM-DD
  orders_count: number;
  net_sales: number;
  taxes: number;
  discounts: number;
  gross_sales: number;
  tips: number;
};

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildUpsertBatch(rows: MetricRow[]) {
  // 9 value columns (updated_at handled server-side)
  const cols =
    "(brand, store_name, day, orders_count, net_sales, taxes, discounts, gross_sales, tips, updated_at)";
  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((r, idx) => {
    const base = idx * 9;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, now())`,
    );
    values.push(
      r.brand,
      r.store_name,
      r.day,
      r.orders_count,
      r.net_sales,
      r.taxes,
      r.discounts,
      r.gross_sales,
      r.tips,
    );
  });

  const sql = `
INSERT INTO daily_store_metrics ${cols}
VALUES ${placeholders.join(",\n")}
ON CONFLICT (brand, store_name, day)
DO UPDATE SET
  orders_count = EXCLUDED.orders_count,
  net_sales    = EXCLUDED.net_sales,
  taxes        = EXCLUDED.taxes,
  discounts    = EXCLUDED.discounts,
  gross_sales  = EXCLUDED.gross_sales,
  tips         = EXCLUDED.tips,
  updated_at   = now();
`;
  return { sql, values };
}

async function main() {
  // 🔧 Adjust months to exactly what you have on S3
  const MONTH_MIN = "2023-09";
  const MONTH_MAX = "2025-10";

  const athenaSql = `
SELECT
  'dunn_brothers' AS brand,
  store_location AS store_name,
  CAST(date_parse(check_ts_str, '%m/%d/%Y %h:%i %p') AS date) AS day,
  COUNT(*) AS orders_count,
  SUM(COALESCE(TRY_CAST(netsales   AS double), 0)) AS net_sales,
  SUM(COALESCE(TRY_CAST(taxes      AS double), 0)) AS taxes,
  SUM(COALESCE(TRY_CAST(discounts  AS double), 0)) AS discounts,
  SUM(COALESCE(TRY_CAST(grosssales AS double), 0)) AS gross_sales,
  SUM(COALESCE(TRY_CAST(tips       AS double), 0)) AS tips
FROM gcp_raw.dunn_brothers_checks_raw
WHERE month >= '${MONTH_MIN}' AND month <= '${MONTH_MAX}'
GROUP BY 1,2,3
ORDER BY day, store_name
`;

  console.log("Running Athena aggregation...");
  const raw = await runAthenaQuery(athenaSql);
  console.log(`Athena returned ${raw.length.toLocaleString()} daily rows.`);

  const rows: MetricRow[] = raw.map((r) => ({
    brand: r.brand,
    store_name: r.store_name,
    day: r.day, // Athena returns date as YYYY-MM-DD string
    orders_count: toInt(r.orders_count),
    net_sales: toNum(r.net_sales),
    taxes: toNum(r.taxes),
    discounts: toNum(r.discounts),
    gross_sales: toNum(r.gross_sales),
    tips: toNum(r.tips),
  }));

  console.log("Upserting into Neon...");
  const client = await pool.connect();
  try {
    // Batches keep SQL size sane
    const batches = chunk(rows, 500);
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      const { sql, values } = buildUpsertBatch(b);
      await client.query("BEGIN");
      await client.query(sql, values);
      await client.query("COMMIT");

      if ((i + 1) % 10 === 0 || i === batches.length - 1) {
        console.log(`  upserted batch ${i + 1}/${batches.length}`);
      }
    }
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }

  console.log("✅ Backfill complete.");
}

main().catch((err) => {
  console.error("❌ Backfill failed:", err);
  process.exit(1);
});
