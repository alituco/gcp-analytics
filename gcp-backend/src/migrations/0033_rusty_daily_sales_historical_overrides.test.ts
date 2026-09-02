import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migrationSql = readFileSync(
  join(__dirname, "0033_rusty_daily_sales_historical_overrides.sql"),
  "utf8",
);

const SOURCE_SHA256 =
  "b2f3ed9575b30dfdc8196f9c3a22ec662534e41847ea4cbe471e59757cfd4e43";
const BEAUMONT_MANIFEST_SHA256 =
  "4ea8a7a5ad6f74944ab5e480bb246ce1630aa403ad2069ba4aec1981e0c174bb";

type OverrideSeed = Readonly<{
  storeNumber: number;
  businessDate: string;
  netSales: string | null;
  transCount: number | null;
}>;

function extractSeed(batchKey: string): OverrideSeed[] {
  const statementStarts = Array.from(
    migrationSql.matchAll(
      /WITH source_values\(store_number, business_date, net_sales, trans_count\) AS \(/g,
    ),
    (match) => match.index,
  );

  const statement = statementStarts
    .map((start, index) =>
      migrationSql.slice(
        start,
        statementStarts[index + 1] ?? migrationSql.indexOf("DO $$", start),
      ),
    )
    .find((candidate) => candidate.includes(`'${batchKey}'`));

  if (!statement) throw new Error(`Missing override seed for ${batchKey}`);

  const valuesStart = statement.indexOf("\n  VALUES\n");
  const valuesEnd = statement.indexOf("\n), resolved AS (", valuesStart);
  if (valuesStart < 0 || valuesEnd < 0) {
    throw new Error(`Malformed override seed for ${batchKey}`);
  }

  const values = statement.slice(
    valuesStart + "\n  VALUES\n".length,
    valuesEnd,
  );
  const rows = Array.from(
    values.matchAll(
      /^\s*\(\s*(\d+),\s*DATE '(\d{4}-\d{2}-\d{2})',\s*(NULL::numeric\(18, 2\)|([0-9]+\.[0-9]{2})::numeric\(18, 2\)),\s*(NULL::integer|(\d+))\s*\),?\s*$/gm,
    ),
    (match): OverrideSeed => ({
      storeNumber: Number(match[1]),
      businessDate: match[2],
      netSales: match[4] ?? null,
      transCount: match[6] === undefined ? null : Number(match[6]),
    }),
  );

  const tupleCount = values
    .split("\n")
    .filter((line) => /^\s*\(/.test(line)).length;
  assert.equal(rows.length, tupleCount, "every seed tuple must be parseable");

  return rows;
}

function inclusiveDates(start: string, end: string): string[] {
  const cursor = new Date(`${start}T00:00:00.000Z`);
  const last = new Date(`${end}T00:00:00.000Z`);
  const dates: string[] = [];

  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return dates;
}

function manifestHash(rows: readonly OverrideSeed[]): string {
  const normalized = rows
    .map(
      (row) =>
        `${row.storeNumber}|${row.businessDate}|${row.netSales ?? ""}|${row.transCount ?? ""}`,
    )
    .join("\n");
  return createHash("sha256").update(normalized).digest("hex");
}

test("migration creates an audited, metric-specific Rusty override table", () => {
  assert.match(
    migrationSql,
    /CREATE TABLE IF NOT EXISTS public\.rusty_daily_store_sales_overrides/,
  );
  assert.match(migrationSql, /net_sales numeric\(18, 2\)/);
  assert.match(migrationSql, /trans_count integer/);
  assert.match(migrationSql, /correction_batch_key text NOT NULL/);
  assert.match(migrationSql, /source_reference text NOT NULL/);
  assert.match(migrationSql, /source_sha256 text NOT NULL/);
  assert.match(migrationSql, /reason text NOT NULL/);
  assert.match(migrationSql, /active boolean NOT NULL DEFAULT true/);
  assert.match(
    migrationSql,
    /CHECK \(net_sales IS NOT NULL OR trans_count IS NOT NULL\)/,
  );
  assert.match(migrationSql, /canonical_count <> 211/);
  assert.match(migrationSql, /plum_count <> 211/);
  assert.match(migrationSql, /complete_count <> 211/);
  assert.equal(migrationSql.match(new RegExp(SOURCE_SHA256, "g"))?.length, 2);

  assert.doesNotMatch(
    migrationSql,
    /(?:INSERT INTO|UPDATE) public\.(?:plum_daily_store_sales|pos_daily_store_sales_canonical)/,
    "the hotfix must not mutate source or canonical sales rows",
  );
});

test("Beaumont seed contains the 207 audited traffic-only dates", () => {
  const rows = extractSeed("confiance_beaumont_traffic_2025");
  const expectedDates = inclusiveDates("2025-01-01", "2025-07-27").filter(
    (date) => date !== "2025-01-21",
  );

  assert.equal(rows.length, 207);
  assert.ok(rows.every((row) => row.storeNumber === 3848));
  assert.ok(rows.every((row) => row.netSales === null));
  assert.ok(rows.every((row) => row.transCount !== null));
  assert.deepEqual(
    rows.map((row) => row.businessDate),
    expectedDates,
  );
  assert.equal(
    rows.reduce((sum, row) => sum + (row.transCount ?? 0), 0),
    14_496,
  );
  assert.equal(manifestHash(rows), BEAUMONT_MANIFEST_SHA256);
});

test("confirmed missing store-days seed changes only the approved metrics", () => {
  const rows = extractSeed("confiance_missing_store_days_2025");

  assert.deepEqual(rows, [
    {
      storeNumber: 3769,
      businessDate: "2025-04-29",
      netSales: "2705.17",
      transCount: null,
    },
    {
      storeNumber: 3971,
      businessDate: "2025-04-12",
      netSales: "1008.30",
      transCount: 57,
    },
    {
      storeNumber: 3971,
      businessDate: "2025-07-02",
      netSales: "1072.96",
      transCount: 64,
    },
    {
      storeNumber: 3848,
      businessDate: "2025-07-28",
      netSales: "97.70",
      transCount: 9,
    },
  ]);

  assert.equal(
    rows.reduce((sum, row) => sum + Number(row.netSales ?? 0), 0),
    4_884.13,
  );
});

test("combined manifest has exactly 211 unique rows and approved metric counts", () => {
  const rows = [
    ...extractSeed("confiance_beaumont_traffic_2025"),
    ...extractSeed("confiance_missing_store_days_2025"),
  ];
  const keys = rows.map((row) => `${row.storeNumber}:${row.businessDate}`);

  assert.equal(rows.length, 211);
  assert.equal(new Set(keys).size, 211);
  assert.equal(rows.filter((row) => row.netSales !== null).length, 4);
  assert.equal(rows.filter((row) => row.transCount !== null).length, 210);
});
