import assert from "node:assert/strict";
import test from "node:test";

import { pool } from "../../config/db";
import { buildAccountingInvoiceCsv } from "./franchiseeInvoiceAccountingExport.service";

type QueryResult = { rows: unknown[] };
type QueryFunction = (sql: string, values?: unknown[]) => Promise<QueryResult>;

test("scopes automated accounting exports without changing the page export", async () => {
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
    const runExport = await buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "both",
      invoiceIds: [102, 101, 102],
    });
    const pageExport = await buildAccountingInvoiceCsv({
      weekEnd: "2026-08-02",
      fund: "both",
    });

    assert.deepEqual(invoiceFilters, [[102, 101], null]);
    assert.equal(runExport.rowCount, 2);
    assert.equal(pageExport.rowCount, 2);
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
