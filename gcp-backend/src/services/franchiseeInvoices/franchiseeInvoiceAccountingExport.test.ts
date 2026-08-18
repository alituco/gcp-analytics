import assert from "node:assert/strict";
import test from "node:test";

import { pool } from "../../config/db";
import {
  buildAccountingInvoiceCsv,
  buildAccountingInvoicePreviewCsv,
  getAccountingExportSettings,
} from "./franchiseeInvoiceAccountingExport.service";

type QueryResult = { rows: unknown[] };
type QueryFunction = (sql: string, values?: unknown[]) => Promise<QueryResult>;

test("limits accounting customer options to invoice-enabled stores", async () => {
  const mutablePool = pool as unknown as { query: QueryFunction };
  const originalQuery = mutablePool.query;

  mutablePool.query = async (sql, values = []) => {
    if (sql.includes("franchisee_invoice_accounting_export_settings")) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            brand_key: "rusty_taco",
            tran_id_template: "{invoiceNumber}",
            account: "12100",
            subsidiary: "32",
            updated_at: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.stores s")) {
      assert.match(sql, /JOIN public\.franchisee_invoice_store_settings cfg/);
      assert.match(sql, /cfg\.invoice_generation_enabled = true/);
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            store_id: 101,
            store_key: "3770",
            store_name: "Denton",
            customer_name: null,
            include_in_export: true,
          },
        ],
      };
    }
    throw new Error(`unexpected query: ${sql}`);
  };

  try {
    const settings = await getAccountingExportSettings();
    assert.deepEqual(
      settings.customers.map((customer) => customer.storeKey),
      ["3770"],
    );
  } finally {
    mutablePool.query = originalQuery;
  }
});

test("builds separate scoped fund exports without changing the page export", async () => {
  const mutablePool = pool as unknown as { query: QueryFunction };
  const originalQuery = mutablePool.query;
  const invoiceFilters: unknown[] = [];

  mutablePool.query = async (sql, values = []) => {
    if (sql.includes("franchisee_invoice_accounting_export_settings")) {
      return {
        rows: [
          {
            brand_key: "rusty_taco",
            tran_id_template: "{invoiceNumber}",
            account: "Royalty Receivable",
            subsidiary: "Rusty Taco",
            updated_at: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.fiscal_periods")) {
      return { rows: [{ period_number: 7, week_number: 4 }] };
    }
    if (sql.includes("FROM public.franchisee_invoices i")) {
      assert.match(sql, /i\.id = ANY\(\$4::bigint\[\]\)/);
      invoiceFilters.push(values[3]);
      return {
        rows: [
          {
            invoice_number: "RT-2026-0001",
            issue_date: "2026-08-03",
            store_key: "3770",
            store_name: "Denton",
            customer_name: "Ormi Ploutou, LLC",
            royalty_amount: "100.00",
            ad_fund_amount: "20.00",
          },
        ],
      };
    }
    throw new Error(`unexpected query: ${sql}`);
  };

  try {
    const royaltyExport = await buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "royalty",
      invoiceIds: [102, 101, 102],
    });
    const adFundExport = await buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "adFund",
      invoiceIds: [102, 101, 102],
    });
    const pageExport = await buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "both",
    });

    assert.deepEqual(invoiceFilters, [[102, 101], [102, 101], null]);
    assert.equal(royaltyExport.rowCount, 1);
    assert.equal(royaltyExport.filename, "RT_Royalty_Fund_P7W4_2026-08-02.csv");
    assert.match(royaltyExport.csv, /,Royalty,/);
    assert.doesNotMatch(royaltyExport.csv, /,Advertising Fund,/);
    assert.equal(adFundExport.rowCount, 1);
    assert.equal(
      adFundExport.filename,
      "RT_Advertising_Fund_P7W4_2026-08-02.csv",
    );
    assert.match(adFundExport.csv, /,Advertising Fund,/);
    assert.doesNotMatch(adFundExport.csv, /,Royalty,/);
    assert.equal(pageExport.rowCount, 2);
    assert.doesNotMatch(royaltyExport.csv, /TEST ONLY|TEST-ONLY/);
    assert.doesNotMatch(adFundExport.csv, /TEST ONLY|TEST-ONLY/);
    assert.doesNotMatch(pageExport.csv, /TEST ONLY|TEST-ONLY/);
  } finally {
    mutablePool.query = originalQuery;
  }
});

test("rejects non-integer invoice IDs before querying", async () => {
  await assert.rejects(
    buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "both",
      invoiceIds: [1.5],
    }),
    /invoiceIds must contain positive integers/,
  );
});

test("builds a TEST_ONLY preview CSV from included customer mappings", async () => {
  const mutablePool = pool as unknown as { query: QueryFunction };
  const originalQuery = mutablePool.query;
  const observedQueries: string[] = [];

  mutablePool.query = async (sql, values = []) => {
    observedQueries.push(sql);
    if (sql.includes("franchisee_invoice_accounting_export_settings")) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            brand_key: "rusty_taco",
            tran_id_template:
              "{customer}|{storeKey}|{period}|{weekEnd}|{invoiceNumber}",
            account: "12100",
            subsidiary: "32",
            updated_at: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.fiscal_periods")) {
      assert.deepEqual(values, ["rusty_taco", "2026-08-02"]);
      return { rows: [{ period_number: 7, week_number: 4 }] };
    }
    if (
      sql.includes("FROM public.stores s") &&
      sql.includes("franchisee_invoice_accounting_customers")
    ) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            store_id: 101,
            store_key: "3770",
            store_name: "Denton",
            customer_name: "Ormi Ploutou, LLC",
            include_in_export: true,
          },
          {
            store_id: 102,
            store_key: "3826",
            store_name: "Hurst",
            customer_name: "Excluded Franchisee",
            include_in_export: false,
          },
          {
            store_id: 103,
            store_key: "536",
            store_name: "Las Colinas",
            customer_name: null,
            include_in_export: null,
          },
        ],
      };
    }
    throw new Error(`unexpected query: ${sql}`);
  };

  try {
    const result = await buildAccountingInvoicePreviewCsv({
      weekEnd: "2026-08-02",
      fund: "both",
      invoices: [
        {
          invoiceNumber: "PREVIEW-3770",
          issueDate: "2026-08-02",
          storeId: 101,
          storeKey: "3770",
          storeName: "Denton",
          royaltyAmount: 123.456,
          adFundAmount: 20,
        },
        {
          invoiceNumber: "PREVIEW-3826",
          issueDate: "2026-08-02",
          storeId: 102,
          storeKey: "3826",
          storeName: "Hurst",
          royaltyAmount: 999,
          adFundAmount: 999,
        },
        {
          invoiceNumber: "PREVIEW-0536",
          issueDate: "2026-08-02",
          storeId: 103,
          storeKey: "536",
          storeName: "Las Colinas",
          royaltyAmount: 0,
          adFundAmount: 12.34,
        },
      ],
    });

    assert.equal(
      result.filename,
      "TEST_ONLY_RT_Royalty_and_Advertising_Fund_P7W4_2026-08-02.csv",
    );
    assert.equal(result.periodStart, "2026-07-27");
    assert.equal(result.periodEnd, "2026-08-02");
    assert.equal(result.fiscalLabel, "P7W4");
    assert.equal(result.rowCount, 3);
    assert.equal(
      result.csv,
      [
        "customer,memo,tranDate,tranId,Account,itemLine_Item,Subsidiary,itemLine_Rate,billCountry",
        '"Ormi Ploutou, LLC","TEST ONLY - DO NOT IMPORT - Ormi Ploutou, LLC,Royalty Fund (P7W4)",8/2/2026,"TEST-ONLY-Ormi Ploutou, LLC|3770|P7W4|8/2/2026|PREVIEW-3770",TEST ONLY - DO NOT IMPORT,Royalty,32,123.46,United States',
        '"Ormi Ploutou, LLC","TEST ONLY - DO NOT IMPORT - Ormi Ploutou, LLC,Advertising Fund (P7W4)",8/2/2026,"TEST-ONLY-Ormi Ploutou, LLC|3770|P7W4|8/2/2026|PREVIEW-3770",TEST ONLY - DO NOT IMPORT,Advertising Fund,32,20.00,United States',
        '0536-Las Colinas,"TEST ONLY - DO NOT IMPORT - 0536-Las Colinas,Advertising Fund (P7W4)",8/2/2026,TEST-ONLY-0536-Las Colinas|536|P7W4|8/2/2026|PREVIEW-0536,TEST ONLY - DO NOT IMPORT,Advertising Fund,32,12.34,United States',
        "",
      ].join("\r\n"),
    );
    assert.doesNotMatch(result.csv, /Excluded Franchisee|PREVIEW-3826|999\.00/);
    assert.equal(observedQueries.length, 3);
    assert.equal(
      observedQueries.some((sql) =>
        sql.includes("FROM public.franchisee_invoices i"),
      ),
      false,
    );
  } finally {
    mutablePool.query = originalQuery;
  }
});
