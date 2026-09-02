import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  listInvoiceHeaderEvidence,
  listLaborDailyEvidence,
  listMetricCoverageStores,
  upsertMetricIngestionObservation,
} from "./metricQuality.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("coverage starts from the store population and defaults missing configuration to unverified", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(sql, /FROM public\.stores store/);
    assert.match(sql, /CROSS JOIN metric_types metric/);
    assert.match(sql, /LEFT JOIN public\.store_metric_source_periods period/);
    assert.match(sql, /COALESCE\(period\.availability_state, 'unverified'\)/);
    assert.match(sql, /store\.is_active = true/);
    assert.match(sql, /period\.effective_start_date <= \$2::date/);
    assert.match(sql, /period\.effective_end_date >= \$2::date/);
    assert.match(sql, /cardinality\(\$3::integer\[\]\) = 0/);
    return {
      rows: [
        {
          store_id: 29,
          store_key: "3959",
          store_id_num: 3959,
          store_name: "IAD Dulles",
          metric_type: "labor",
          availability_state: "unverified",
          source_system: null,
          effective_start_date: "2026-08-31",
          effective_end_date: null,
          reason_code: "metric_source_configuration_missing",
          reason:
            "No effective metric source configuration exists for this store and date.",
        },
      ],
      rowCount: 1,
    };
  });

  assert.deepEqual(
    await listMetricCoverageStores({
      brandKey: "rusty_taco",
      effectiveDate: "2026-08-31",
      storeIdNums: [3959],
    }),
    [
      {
        storeId: 29,
        storeKey: "3959",
        storeIdNum: 3959,
        storeName: "IAD Dulles",
        metricType: "labor",
        availability: {
          state: "unverified",
          sourceSystem: null,
          effectiveStartDate: "2026-08-31",
          effectiveEndDate: null,
          reasonCode: "metric_source_configuration_missing",
          reason:
            "No effective metric source configuration exists for this store and date.",
        },
      },
    ],
  );
});

test("labor evidence uses brand-authoritative operating sales and positive-labor days", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(sql, /generate_series/);
    assert.match(sql, /period\.availability_state = 'expected'/);
    assert.match(sql, /public\.pos_daily_store_sales_canonical sales/);
    assert.match(sql, /FROM public\.dunn_daily_store_sales sales/);
    assert.match(sql, /\$1 <> 'dunn_brothers'/);
    assert.match(sql, /\$1 = 'dunn_brothers'/);
    assert.match(sql, /LEFT JOIN operating_sales sales/);
    assert.match(sql, /public\.plum_daily_store_labor labor/);
    assert.match(sql, /COALESCE\(sales\.trans_count, 0\) > 0/);
    assert.match(sql, /COALESCE\(sales\.net_sales, 0\) <> 0/);
    assert.match(sql, /COALESCE\(sales\.gross_sales, 0\) <> 0/);
    assert.match(sql, /COALESCE\(labor\.labor_hours, 0\) > 0/);
    assert.match(sql, /COALESCE\(labor\.labor_cost, 0\) > 0/);
    assert.match(sql, /labor\.no_data/);
    assert.match(sql, /attestation\.attestation_type = 'verified_zero'/);
    return {
      rows: [
        {
          store_id: 29,
          business_date: "2026-08-01",
          labor_hours: null,
          labor_cost: null,
          no_data: null,
          source_system: null,
          has_labor_row: false,
          verified_zero: false,
        },
        {
          store_id: 29,
          business_date: "2026-08-02",
          labor_hours: "8",
          labor_cost: "160",
          no_data: false,
          source_system: "plum_pos",
          has_labor_row: true,
          verified_zero: false,
        },
      ],
      rowCount: 2,
    };
  });

  const evidence = await listLaborDailyEvidence({
    brandKey: "rusty_taco",
    startDate: "2026-08-01",
    endDate: "2026-08-31",
    storeIds: [29],
  });

  assert.deepEqual(evidence.get(29), [
    {
      businessDate: "2026-08-01",
      laborHours: null,
      laborCost: null,
      noData: false,
      sourceSystem: null,
      hasLaborRow: false,
      verifiedZero: false,
    },
    {
      businessDate: "2026-08-02",
      laborHours: 8,
      laborCost: 160,
      noData: false,
      sourceSystem: "plum_pos",
      hasLaborRow: true,
      verifiedZero: false,
    },
  ]);
});

test("invoice activity uses distinct active non-no_data headers", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(sql, /^SELECT DISTINCT/);
    assert.match(sql, /invoice\.invoice_pk::text/);
    assert.match(sql, /invoice\.no_data = false/);
    assert.match(sql, /invoice\.source_active = true/);
    assert.doesNotMatch(sql, /invoice_items/);
    return { rows: [], rowCount: 0 };
  });

  assert.deepEqual(
    await listInvoiceHeaderEvidence({
      brandKey: "rusty_taco",
      startDate: "2026-07-19",
      endDate: "2026-08-31",
      storeIds: [29],
    }),
    new Map(),
  );
});

test("ingestion observations are idempotent by observation key", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    assert.match(
      sql,
      /^INSERT INTO public\.metric_ingestion_store_observations/,
    );
    assert.match(sql, /ON CONFLICT \(observation_key\)/);
    assert.match(sql, /outcome = EXCLUDED\.outcome/);
    return { rows: [], rowCount: 1 };
  });

  await upsertMetricIngestionObservation({
    observationKey: "plum-invoice:10:29",
    brandKey: "rusty_taco",
    storeId: 29,
    metricType: "invoice_purchases",
    sourceSystem: "plum_pos",
    requestedStartDate: "2026-08-01",
    requestedEndDate: "2026-08-14",
    outcome: "success_empty",
    recordsReceived: 0,
    recordsUpserted: 0,
    sourceRunType: "plum_invoice",
    sourceRunId: 10,
    attemptedAt: new Date("2026-08-15T10:00:00Z"),
  });
});
