import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readParArchive } from "./par";

const annual = "annual-sales-by-store.csv";
const history = "daily-sales-partial.csv";
const coverage = "store-coverage.csv";
const current = "daily-sales-2026-01-01--12-10.csv";
const hours = "hour-of-day-totals-2026-01-01--12-10.csv";
const name = '"Elm, ""East"""';
const files = {
  [annual]: `year,store_number,store_name,par_location_code,transactions,gross_sales_usd,net_sales_usd,daily_status,daily_rows,hour_of_day_status
2024,001,${name},0102,4,45.22,40.21,Verified,2,Pending
2025,1,${name},0102,32,322.00,320.00,Pending,,Pending`,
  [history]: `business_date,store_number,store_name,transactions,gross_sales_usd,net_sales_usd,par_location_code
2024-02-29,1,${name},4,45.52,40.50,0102
2024-03-01,1,${name},0,-0.30,-0.29,0102`,
  [coverage]: `store_number,store_name,daily_report_status,reported_days,first_date,last_date,transactions,gross_sales_usd,net_sales_usd,par_daily_report_generated_at,hour_of_day_net_usd,hourly_minus_daily_usd,hourly_orders,hourly_minus_daily_orders
1,${name},Reported,1,2026-12-10,2026-12-10,3,90.20,85.15,,85.55,0.40,3,0
2,South,No rows returned,0,,,,,,,,,,
3,North,Report failed,0,,,,,,,,,,`,
  [current]: `business_date,store_number,store_name,transactions,gross_sales_usd,net_sales_usd
2026-12-10,1,${name},3,90.20,85.15`,
  [hours]: `period_start,period_end,store_number,store_name,hour_start_local,net_sales_usd,guests,orders
2026-01-01,2026-12-10,1,${name},00:00,0.00,0,1
2026-01-01,2026-12-10,1,${name},22:00,85.55,1,2`,
  "daily-partial-2026-12-11.csv": "This file should never be read.",
};

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "par-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, data: string) =>
    writeFileSync(
      join(dir, file),
      "\uFEFF" + data.replace(/\n/g, "\r\n") + "\r\n",
    );
  for (const [file, data] of Object.entries(files)) write(file, data);
  return { write, read: () => readParArchive(dir, dir) };
}

test("PAR preserves reported dates, refunds, and independent period hours", (t) => {
  const { days, periods, hours } = fixture(t).read();
  assert.equal(periods.length, 3);
  assert.equal(periods[1].daily_rows, null);
  assert.equal(periods[1].hourly_net_cents, null);
  assert.deepEqual(
    days.map((d) => d.business_date),
    ["2024-02-29", "2024-03-01", "2026-12-10"],
  );
  assert.equal(days[1].net_cents, -29);
  assert.deepEqual(days[2], {
    business_date: "2026-12-10",
    store_number: "1",
    store_name: 'Elm, "East"',
    par_location_code: "0102",
    trans_count: 3,
    gross_cents: 9020,
    net_cents: 8515,
  });
  assert.equal(periods[2].hourly_net_cents, 8555);
  assert.deepEqual(
    hours.map((h) => [h.period_start, h.period_end, h.hour, h.net_cents]),
    [
      ["2026-01-01", "2026-12-10", 0, 0],
      ["2026-01-01", "2026-12-10", 22, 8555],
    ],
  );
});

test("PAR never invents a code for a current store missing from the historical roster", (t) => {
  const { write, read } = fixture(t);
  for (const file of [coverage, current, hours] as const) {
    write(file, files[file].replaceAll('1,"Elm', '5,"Elm'));
  }
  const data = read();
  assert.equal(data.days.at(-1)?.par_location_code, null);
  assert.equal(data.periods.at(-1)?.par_location_code, null);
});

const invalid: [keyof typeof files, string, string, RegExp][] = [
  [annual, "2025,1,", "2024,1,", /duplicate/],
  [annual, "0102,32", "1002,32", /location changed/],
  [annual, "2025,1,", "2025,9,", /ambiguous location/],
  [coverage, "No rows returned", "Unknown", /unexpected coverage/],
  [coverage, "85.55,0.40", "85.55,0.01", /coverage differences/],
  [coverage, "Reported,1", "Reported,2", /daily row count/],
  [coverage, "Reported,1,2026-12-10", "Reported,1,2026-12-09", /coverage date/],
  [history, "2024-03-01", "2024-02-29", /duplicate/],
  [history, "2024-03-01", "2025-03-01", /no verified summary/],
  [history, "2024-02-29", "2024-02-30", /invalid business date/],
  [history, "0102", "9999", /wrong location code/],
  [history, "40.50", "40.501", /invalid dollar/],
  [history, "45.52", "45.51", /daily gross_cents mismatch/],
  [current, "2026-12-10", "2026-12-11", /out of range/],
  [current, "85.15", "85.16", /daily net_cents mismatch/],
  [current, ",3,", ",2,", /daily trans_count mismatch/],
  [current, ",3,", ",-1,", /invalid count/],
  [current, "Elm", "Other", /no verified summary/],
  [current, "store_name", "store_number", /invalid header/],
  [current, 'East"""', 'East""', /malformed CSV/],
  [hours, "22:00", "00:00", /duplicate/],
  [hours, "22:00", "24:00", /invalid hour/],
  [hours, "2026-01-01", "2026-02-01", /invalid hour/],
  [hours, "85.55", "85.15", /hourly totals mismatch/],
  [hours, ",1,2", ",1,3", /hourly totals mismatch/],
];
test("PAR rejects duplicate keys, unexpected periods and totals inconsistent with source summaries", (t) => {
  const { write, read } = fixture(t);
  for (const [file, oldValue, value, expected] of invalid) {
    write(file, files[file].replace(oldValue, value));
    assert.throws(
      read,
      expected,
      `${file} replacing ${oldValue} with ${value}`,
    );
    write(file, files[file]);
  }
});
