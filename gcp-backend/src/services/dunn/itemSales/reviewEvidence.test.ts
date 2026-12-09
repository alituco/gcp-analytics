import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../../../config/db";
import type { streamAthenaQueryRows } from "../../athena/athena.service";
import { pairKey } from "./mappingCandidates";
import { getMappingReviewEvidence } from "./reviewEvidence";
import { reviewDayEvidence } from "./mappingReceipts";

test("chain-wide review keeps each exact Plum pair and each measure independent and shares the day scan", async (t) => {
  const date = "2026-11-19";
  let ledgerQueries = 0;
  const product = { itemId: "88882", buttonName: "Cranberry Scone" };
  const other = { itemId: "88882", buttonName: "Cranberry Scone LTO" };
  const zero = { itemId: "88901", buttonName: "Historical Cranberry Scone" };
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("dunn_daily_store_sales")) {
      ledgerQueries++;
      return {
        rows: [
          {
            store_key: "23",
            business_date: date,
            trans_count: 1,
            net_sales: "8.50",
          },
        ],
      };
    }
    if (sql.includes("WITH suggestions AS"))
      return { rows: [product, other, zero] };
    if (sql.includes("net_cents,candidates FROM"))
      return {
        rows: [
          {
            business_date: date,
            name: "Preview Scone",
            quantity: "5",
            net_cents: "850",
            candidates: [product, other],
          },
        ],
      };
    throw new Error("unexpected SQL");
  });
  const query: typeof streamAthenaQueryRows = async (sql, pages) => {
    // This builder must work without an explicit store or item selection.
    assert.match(
      sql,
      /ROW\(l\.item_id,l\.item_name\).*ROW\(pos_id varchar,button_name varchar\)/,
    );
    assert.match(sql, /FROM checked_lines l\s+GROUP BY 1,2,3,4,5,6,7/);
    assert.match(sql, /selection_index\.pos_id,selection_index\.button_name/);
    assert.doesNotMatch(sql, / IN \(\)|JOIN selected_items|s\.selection_index/);
    const common = { business_date: date, store_id: "23" };
    await pages([
      {
        ...common,
        row_type: "coverage",
        check_count: "1",
        item_check_count: "1",
        source_conflict: "0",
      },
      {
        ...common,
        row_type: "item",
        pos_id: product.itemId,
        button_name: product.buttonName,
        quantity: "3",
        net_sales_cents: "600",
        quantity_review_checks: "0",
        net_review_checks: "0",
      },
      {
        ...common,
        row_type: "item",
        pos_id: other.itemId,
        button_name: other.buttonName,
        quantity: "2",
        net_sales_cents: "0",
        quantity_review_checks: "0",
        net_review_checks: "1",
      },
    ]);
    return { queryExecutionId: "offline", rowCount: 3, dataScannedBytes: 0 };
  };
  const first = reviewDayEvidence(date, query);
  assert.equal(first, reviewDayEvidence(date, query));
  assert.equal(
    (await first).evidence.get(pairKey(product))?.netSalesCents,
    600,
  );
  const review = await getMappingReviewEvidence(16, "99062", "Cranberry");
  assert.deepEqual(review, {
    businessDate: date,
    quantity: 5,
    netSalesCents: 850,
    hasMore: false,
    candidates: [
      { ...product, quantity: 3, netSalesCents: 600 },
      { ...other, quantity: 2, netSalesCents: null },
      { ...zero, quantity: 0, netSalesCents: 0 },
    ],
  });
  assert.equal(ledgerQueries, 1);
});

test("a store outside the independent daily ledger prevents a false chain-wide zero", async (t) => {
  const date = "2026-11-18";
  t.mock.method(pool, "query", async () => ({
    rows: [
      { store_key: "23", business_date: date, trans_count: 1, net_sales: "4" },
    ],
  }));
  const query: typeof streamAthenaQueryRows = async (_sql, pages) => {
    await pages(
      ["23", "24"].map((store_id) => ({
        store_id,
        business_date: date,
        row_type: "coverage",
        check_count: "1",
        item_check_count: "1",
        source_conflict: "0",
      })),
    );
    return { queryExecutionId: "offline", rowCount: 2, dataScannedBytes: 0 };
  };
  const result = await reviewDayEvidence(date, query);
  assert.equal(result.complete, false);
  assert.equal(result.evidence.size, 0);
});
