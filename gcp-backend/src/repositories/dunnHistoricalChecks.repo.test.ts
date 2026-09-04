import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  getDunnHistoricalCheckDetailRecord,
  listDunnHistoricalCheckRecords,
  listDunnHistoricalCheckStoreRecords,
  summarizeDunnHistoricalCheckRecords,
} from "./dunnHistoricalChecks.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("list query is Postgres-only, store-scoped, bounded, and keyset paginated", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /FROM public\.dunn_historical_checks/);
      assert.doesNotMatch(sql, /athena|serving\.fact_check/i);
      assert.match(sql, /historical_check\.store_id = ANY\(\$2::bigint\[\]\)/);
      assert.match(sql, /business_date BETWEEN \$3::date AND \$4::date/);
      assert.match(
        sql,
        /business_date DESC, historical_check\.id DESC LIMIT \$10::integer/,
      );
      assert.match(sql, /historical_check\.id < \$9::bigint/);
      assert.doesNotMatch(sql, /websearch_to_tsquery|search_document|ILIKE/);
      assert.match(sql, /historical_check\.reference_number = \$6::text/);
      assert.match(sql, /historical_check\.check_number = \$6::text/);
      assert.match(sql, /to_char\( historical_check\.check_ts,/);
      assert.doesNotMatch(sql, /AT TIME ZONE/i);
      assert.deepEqual(values, [
        "dunn_brothers",
        [11, 12],
        "2026-01-01",
        "2026-01-31",
        11,
        "check-7",
        "closed",
        "2026-01-15",
        "500",
        51,
      ]);
      return {
        rows: [
          {
            historical_check_id: "499",
            check_id: "check-7",
            reference_number: "reference-7",
            check_number: "number-7",
            store_id: "11",
            store_key: "42",
            store_name: "Savage",
            business_date: "2026-01-15",
            check_ts: "2026-01-15T14:05:00.000",
            status: "closed",
            terminal_name: "Counter 1",
            order_type_name: "walk-in",
            order_channel_name: "In Store",
            items_sold_count: -2,
            gross_sales_cents: "-1000",
            discounts_cents: "0",
            net_sales_cents: "-1000",
            taxes_cents: "-80",
            service_charges_cents: "9007199254740993",
            tips_cents: "-100",
            amount_due_cents: "-1080",
            amount_paid_cents: "-1180",
          },
        ],
      };
    },
  );

  const records = await listDunnHistoricalCheckRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: 11,
    checkId: "check-7",
    status: "closed",
    cursor: { businessDate: "2026-01-15", historicalCheckId: "500" },
    limit: 50,
  });

  assert.equal(records[0]?.historicalCheckId, "499");
  assert.equal(records[0]?.checkTimestamp, "2026-01-15T14:05:00.000");
  assert.equal(records[0]?.itemCount, -2);
  assert.equal(records[0]?.grossSalesAmount, "-10.00");
  assert.equal(records[0]?.serviceChargeAmount, "90071992547409.93");
  assert.equal(records[0]?.amountPaid, "-11.80");
});

test("store metadata includes inactive check-bearing stores and authorized availability", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /store\.id = ANY\(\$2::bigint\[\]\)/);
      assert.match(sql, /INNER JOIN LATERAL/);
      assert.match(sql, /ORDER BY historical_check\.business_date ASC/);
      assert.match(sql, /ORDER BY historical_check\.business_date DESC/);
      assert.doesNotMatch(sql, /store\.is_active\s*=\s*true/);
      assert.deepEqual(values, ["dunn_brothers", [11, 12]]);
      return {
        rows: [
          {
            store_id: "11",
            store_key: "42",
            name: "Savage",
            is_active: true,
            start_date: "2020-01-02",
            end_date: "2025-12-17",
          },
          {
            store_id: "12",
            store_key: "2",
            name: "Hennepin Ave",
            is_active: false,
            start_date: "2016-05-01",
            end_date: "2019-03-10",
          },
        ],
      };
    },
  );

  const metadata = await listDunnHistoricalCheckStoreRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
  });
  assert.deepEqual(metadata, {
    stores: [
      { storeId: "11", storeKey: "42", name: "Savage", isActive: true },
      {
        storeId: "12",
        storeKey: "2",
        name: "Hennepin Ave",
        isActive: false,
      },
    ],
    availability: { startDate: "2016-05-01", endDate: "2025-12-17" },
  });
});

test("summary aggregates the complete filtered and authorized result set", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /COUNT\(\*\)::text AS check_count/);
      assert.match(sql, /SUM\(historical_check\.net_sales_cents\)/);
      assert.match(sql, /SUM\(historical_check\.taxes_cents\)/);
      assert.match(sql, /historical_check\.store_id = ANY\(\$2::bigint\[\]\)/);
      assert.match(sql, /business_date BETWEEN \$3::date AND \$4::date/);
      assert.doesNotMatch(sql, /LIMIT|OFFSET|athena/i);
      assert.deepEqual(values, [
        "dunn_brothers",
        [11, 12],
        "2026-01-01",
        "2026-01-31",
        11,
        "check-7",
        null,
      ]);
      return {
        rows: [
          {
            check_count: "42",
            item_count: "120",
            gross_sales_cents: "125050",
            discounts_cents: "5050",
            net_sales_cents: "120000",
            taxes_cents: "9600",
            service_charges_cents: "125",
            tips_cents: "5000",
            amount_due_cents: "129725",
            amount_paid_cents: "134725",
          },
        ],
      };
    },
  );

  const totals = await summarizeDunnHistoricalCheckRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [11, 12],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: 11,
    checkId: "check-7",
    status: null,
  });

  assert.deepEqual(totals, {
    checkCount: 42,
    itemCount: 120,
    grossSalesAmount: "1250.50",
    discountAmount: "50.50",
    netSalesAmount: "1200.00",
    taxAmount: "96.00",
    serviceChargeAmount: "1.25",
    tipAmount: "50.00",
    amountDue: "1297.25",
    amountPaid: "1347.25",
  });
});

test("empty store authorization fails closed without querying", async (t: TestContext) => {
  let queried = false;
  t.mock.method(pool, "query", async () => {
    queried = true;
    return { rows: [] };
  });

  const records = await listDunnHistoricalCheckRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: null,
    checkId: null,
    status: null,
    cursor: null,
    limit: 50,
  });
  assert.deepEqual(records, []);
  assert.equal(queried, false);

  const metadata = await listDunnHistoricalCheckStoreRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [],
  });
  assert.deepEqual(metadata, {
    stores: [],
    availability: { startDate: null, endDate: null },
  });
  assert.equal(queried, false);

  const totals = await summarizeDunnHistoricalCheckRecords({
    brandKey: "dunn_brothers",
    allowedStoreIds: [],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: null,
    checkId: null,
    status: null,
  });
  assert.deepEqual(totals, {
    checkCount: 0,
    itemCount: 0,
    grossSalesAmount: "0.00",
    discountAmount: "0.00",
    netSalesAmount: "0.00",
    taxAmount: "0.00",
    serviceChargeAmount: "0.00",
    tipAmount: "0.00",
    amountDue: "0.00",
    amountPaid: "0.00",
  });
  assert.equal(queried, false);
});

test("detail lookup is exact, store-scoped, and joins only safe receipt data", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /historical_check\.id = \$3::bigint/);
      assert.match(sql, /historical_check\.store_id = ANY\(\$2::bigint\[\]\)/);
      assert.match(sql, /receipt\.receipt_payload/);
      assert.match(sql, /receipt\.receipt_text/);
      assert.match(sql, /receipt\.text_sanitizer_version/);
      assert.doesNotMatch(sql, /sanitized_html/);
      assert.doesNotMatch(sql, /source_payload|customer|payment/i);
      assert.deepEqual(values, ["dunn_brothers", [11], "499"]);
      return {
        rows: [
          {
            historical_check_id: "499",
            check_id: "check-7",
            reference_number: "reference-7",
            check_number: "number-7",
            store_id: "11",
            store_key: "42",
            store_name: "Savage",
            business_date: "2026-01-15",
            check_ts: null,
            status: "closed",
            terminal_name: null,
            order_type_name: null,
            order_channel_name: null,
            items_sold_count: 1,
            gross_sales_cents: "525",
            discounts_cents: null,
            net_sales_cents: "525",
            taxes_cents: null,
            service_charges_cents: null,
            tips_cents: null,
            amount_due_cents: "525",
            amount_paid_cents: "525",
            source_system: "plum_pos",
            source_store_id: "42",
            receipt_payload: { items: [] },
            receipt_text: "CHECK 7\nLatte                 5.25",
            text_sanitizer_version: "receipt-text-v1",
          },
        ],
      };
    },
  );

  const detail = await getDunnHistoricalCheckDetailRecord({
    brandKey: "dunn_brothers",
    allowedStoreIds: [11],
    historicalCheckId: "499",
  });
  assert.equal(detail?.checkId, "check-7");
  assert.equal(detail?.receiptText, "CHECK 7\nLatte                 5.25");
  assert.equal(detail?.sanitizerVersion, "receipt-text-v1");
});
