import "dotenv/config";

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { Pool } from "pg";

const AWS_PROFILE = process.env.AWS_PROFILE?.trim() || "gcp-org";
const AWS_REGION = process.env.AWS_REGION?.trim() || "us-west-1";
const OUTPUT_DIR = path.resolve(
  process.cwd(),
  "../scratch/dunn_checks_pipeline/output",
);
const OUTPUT_PATH = path.join(OUTPUT_DIR, "dunn_check_daily_control_v1.csv.gz");
const S3_URI =
  "s3://gcp-lake-dev/raw/historical_data/dunn_brothers/" +
  "plum_transition_checks/control/v1/daily/" +
  "dunn_check_daily_control_v1.csv.gz";

const COLUMNS = [
  "store_id",
  "store_name",
  "registry_is_active",
  "business_date",
  "expected_transactions",
  "expected_net_sales",
  "expected_gross_sales",
  "expected_tax",
  "expected_net_sales_source",
  "expected_transactions_source",
  "has_scraped_row",
  "has_check_row",
  "direct_transactions",
  "direct_net_sales",
  "direct_gross_sales",
  "direct_tax",
  "direct_source",
  "plum_start_date",
  "transition_evidence",
  "source_refreshed_at",
] as const;

type ControlRow = Record<(typeof COLUMNS)[number], unknown>;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text =
    typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function csvText(rows: ControlRow[]): string {
  const lines = [
    COLUMNS.map(csvCell).join(","),
    ...rows.map((row) =>
      COLUMNS.map((column) => csvCell(row[column])).join(","),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required");
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 2,
  });

  try {
    const result = await pool.query<ControlRow>(`
      SELECT
        lpad(s.store_key, 3, '0') AS store_id,
        s.display_name AS store_name,
        s.is_active AS registry_is_active,
        daily.business_date::text AS business_date,
        daily.trans_count AS expected_transactions,
        daily.net_sales AS expected_net_sales,
        daily.gross_sales AS expected_gross_sales,
        daily.tax AS expected_tax,
        daily.net_sales_source AS expected_net_sales_source,
        daily.trans_count_source AS expected_transactions_source,
        daily.has_scraped_row,
        daily.has_check_row,
        direct.trans_count AS direct_transactions,
        direct.net_sales AS direct_net_sales,
        direct.gross_sales AS direct_gross_sales,
        direct.tax AS direct_tax,
        direct.source AS direct_source,
        transition.plum_start_date::text AS plum_start_date,
        transition.evidence AS transition_evidence,
        daily.source_refreshed_at::text AS source_refreshed_at
      FROM public.dunn_daily_store_sales AS daily
      INNER JOIN public.stores AS s
        ON s.brand_key = daily.brand_key
       AND s.id = daily.store_id
      LEFT JOIN public.plum_daily_store_sales AS direct
        ON direct.brand_key = daily.brand_key
       AND direct.store_id = daily.store_id
       AND direct.business_date = daily.business_date
      LEFT JOIN public.dunn_store_source_transitions AS transition
        ON transition.brand_key = daily.brand_key
       AND transition.store_id = daily.store_id
      WHERE daily.brand_key = 'dunn_brothers'
        AND daily.business_date >= DATE '2025-01-01'
        AND daily.business_date < CURRENT_DATE
      ORDER BY daily.business_date, lpad(s.store_key, 3, '0')
    `);

    if (result.rows.length < 20_000) {
      throw new Error(
        `Expected at least 20,000 Dunn control rows; found ${result.rows.length}`,
      );
    }

    mkdirSync(OUTPUT_DIR, { recursive: true });
    writeFileSync(OUTPUT_PATH, gzipSync(csvText(result.rows), { level: 9 }));

    execFileSync(
      "aws",
      [
        "s3",
        "cp",
        OUTPUT_PATH,
        S3_URI,
        "--profile",
        AWS_PROFILE,
        "--region",
        AWS_REGION,
        "--content-type",
        "text/csv",
        "--content-encoding",
        "gzip",
        "--metadata",
        "source=neon-dunn-daily-store-sales,version=v1",
        "--only-show-errors",
      ],
      { stdio: "inherit" },
    );

    const firstDate = String(result.rows[0]?.business_date ?? "");
    const lastDate = String(
      result.rows[result.rows.length - 1]?.business_date ?? "",
    );
    process.stdout.write(
      `${JSON.stringify(
        {
          rows: result.rows.length,
          firstDate,
          lastDate,
          localPath: OUTPUT_PATH,
          s3Uri: S3_URI,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await pool.end();
  }
}

void main();
