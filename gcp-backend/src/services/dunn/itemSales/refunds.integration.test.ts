import assert from "node:assert/strict";
import test from "node:test";
import {
  streamAthenaQueryRows,
  type AthenaQueryRow,
} from "../../athena/athena.service";
import { dunnHotColdAthenaSourceTables } from "../hotCold/sourceQuery.service";
import { buildItemSalesExportSql } from "./queries";

type FixtureItem = {
  qty: number;
  amount: number;
  itemID?: string;
  buttonName?: string;
  pjn?: number;
  itemDiscount?: number;
};
type FixtureCheck = {
  items: FixtureItem[];
  isRefund?: boolean | string;
  orderType?: string;
  voids?: Record<string, unknown>[];
  comps?: Record<string, unknown>[];
};
type FixtureCase = {
  label: string;
  checks: FixtureCheck[];
  quantity: number;
  netCents: number;
  unresolved?: boolean;
};

function literal(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

// Only the source tables are replaced. Refund JSON parsing, physical-line
// handling, void attribution, coverage and final totals execute the real SQL.
function fixtureSql(cases: FixtureCase[]): { sql: string; checkCount: number } {
  const date = "2026-10-26";
  const selections = cases.map((entry, index) => ({
    itemId: String(10000 + index),
    itemName: entry.label,
    buttonNames: [entry.label],
  }));
  const checkValues: string[] = [];
  const itemValues: string[] = [];
  for (const [index, entry] of cases.entries()) {
    for (const check of entry.checks) {
      const checkNum = String(checkValues.length + 1);
      const items = check.items.map((item, itemIndex) => ({
        ...item,
        itemID: item.itemID ?? selections[index].itemId,
        buttonName: item.buttonName ?? entry.label,
        jn: itemIndex + 1,
      }));
      const checkJson = { voids: [], comps: [], ...check, items };
      const gross = items.reduce((sum, item) => sum + item.amount, 0);
      const net = items.reduce(
        (sum, item) => sum + item.amount - (item.itemDiscount ?? 0),
        0,
      );
      checkValues.push(
        `(${literal(checkNum)},${literal(JSON.stringify(checkJson))},${net},${gross})`,
      );
      for (const item of items) {
        itemValues.push(
          `(${literal(checkNum)},${literal(String(item.jn))},${literal(item.itemID)},${literal(item.buttonName)},${item.qty},${item.amount},${literal(JSON.stringify(item))})`,
        );
      }
    }
  }
  const generated = buildItemSalesExportSql({
    startDate: date,
    endDate: date,
    sourceThroughDate: date,
    storeIds: [42],
    items: selections,
  });
  const start = generated.indexOf(" selected_items(");
  assert.ok(start > 0, "The production selection CTE must be present");
  const join = `JOIN ${dunnHotColdAthenaSourceTables().checks} d`;
  const tail = generated.slice(start);
  assert.equal(tail.split(join).length, 2, "Replace exactly one check table");
  const production = tail.replace(join, "JOIN fixture_documents d");
  // Fail before network access if a real FROM/JOIN table survived replacement.
  assert.doesNotMatch(
    production.replace(/\bIS\s+NOT\s+DISTINCT\s+FROM\b/gi, "NULL_SAFE_EQUAL"),
    /\b(?:FROM|JOIN)\s+[\w"]+\.[\w"]/i,
  );
  const fixtures = `fixture_documents AS (
 SELECT 'dunn_brothers' AS restaurant,'42' AS site_id,DATE '${date}' AS busi_date,
 check_num,check_num AS order_num,CONCAT('fixture/',check_num) AS source_key,
 '${date}' AS dt,check_text AS check_json,
 CAST(net_cents AS bigint) AS net_sales,CAST(gross_cents AS bigint) AS gross_amount
 FROM (VALUES ${checkValues.join(",")}) AS t(check_num,check_text,net_cents,gross_cents)
), scoped_checks AS (
 SELECT 42 AS store_id_num,restaurant,site_id,busi_date,check_num,order_num,
 source_key AS check_source_key FROM fixture_documents
), scoped_items AS (
 SELECT 42 AS store_id_num,DATE '${date}' AS busi_date,check_num,check_num AS order_num,
 '1' AS timeslip_id,item_jn,item_id,button_name,CAST(qty AS double) AS qty,
 CAST(amount AS bigint) AS amount,item_text AS item_json,
 TIMESTAMP '${date} 12:00:00' AS ingested_at
 FROM (VALUES ${itemValues.join(",")}) AS t(check_num,item_jn,item_id,button_name,qty,amount,item_text)
)`;
  return {
    sql: `WITH ${fixtures},\n${production}`,
    checkCount: checkValues.length,
  };
}

test(
  "Dunn refund units use explicit check flags without changing money, coverage or adjustment gates",
  {
    skip:
      process.env.RUN_DUNN_ITEM_SALES_ATHENA_TESTS !== "true"
        ? "Set RUN_DUNN_ITEM_SALES_ATHENA_TESTS=true for the zero-source-scan Athena fixture"
        : false,
    timeout: 120_000,
  },
  async (context) => {
    const cases: FixtureCase[] = [
      {
        label: "Explicit refund",
        checks: [{ isRefund: true, items: [{ qty: 2, amount: -1000 }] }],
        quantity: 0,
        netCents: -1000,
      },
      {
        label: "Refund order type",
        checks: [
          {
            isRefund: false,
            orderType: " ReFuNd ",
            items: [{ qty: 1, amount: -300 }],
          },
        ],
        quantity: 0,
        netCents: -300,
      },
      {
        label: "Unmarked negative price",
        checks: [
          {
            isRefund: "invalid",
            orderType: "Sale",
            items: [{ qty: 1, amount: -300 }],
          },
        ],
        quantity: 1,
        netCents: -300,
      },
      {
        label: "Free sale",
        checks: [{ items: [{ qty: 2, amount: 0 }] }],
        quantity: 2,
        netCents: 0,
      },
      {
        label: "Signed nonrefund",
        checks: [{ isRefund: false, items: [{ qty: -0.5, amount: -200 }] }],
        quantity: -0.5,
        netCents: -200,
      },
      {
        label: "Signed explicit refund",
        checks: [{ isRefund: true, items: [{ qty: -1, amount: -500 }] }],
        quantity: 0,
        netCents: -500,
      },
      {
        label: "Refund child",
        checks: [
          {
            isRefund: true,
            items: [
              {
                itemID: "9000",
                buttonName: "Unselected parent",
                qty: 2,
                amount: -1000,
              },
              { qty: 2, amount: 0, pjn: 1 },
            ],
          },
        ],
        quantity: 0,
        netCents: 0,
      },
      {
        label: "Sale and refund",
        checks: [
          { items: [{ qty: 3, amount: 1500 }] },
          { isRefund: true, items: [{ qty: 1, amount: -500 }] },
        ],
        quantity: 3,
        netCents: 1000,
      },
      {
        label: "Ordinary void",
        checks: [
          {
            items: [{ qty: 3, amount: 1500 }],
            voids: [{ itemID: "10008", qty: 1, amount: 500 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
      },
      {
        label: "Refund with void",
        checks: [
          {
            isRefund: true,
            items: [{ qty: 2, amount: -1000 }],
            voids: [{ itemID: "10009", qty: 1, amount: 500 }],
          },
        ],
        quantity: 0,
        netCents: -1500,
        unresolved: true,
      },
      {
        label: "Unidentified void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000 }],
            voids: [{ qty: 1, amount: 500 }],
          },
        ],
        quantity: 2,
        netCents: 1000,
        unresolved: true,
      },
      {
        label: "Discounted void",
        checks: [
          {
            items: [{ qty: 2, amount: 1000, itemDiscount: 100 }],
            voids: [{ itemID: "10011", qty: 1, amount: 500 }],
          },
        ],
        quantity: 1,
        netCents: 400,
        unresolved: true,
      },
      {
        label: "Ambiguous alias void",
        checks: [
          {
            items: [
              { qty: 2, amount: 1000 },
              { qty: 1, amount: 500, buttonName: "Other exact name" },
            ],
            voids: [{ itemID: "10012", qty: 1, amount: 500 }],
          },
        ],
        quantity: 1,
        netCents: 500,
        unresolved: true,
      },
      {
        label: "Comp remains unresolved",
        checks: [
          { items: [{ qty: 1, amount: 500 }], comps: [{ amount: 100 }] },
        ],
        quantity: 1,
        netCents: 500,
        unresolved: true,
      },
      {
        label: "Similar nonrefund type",
        checks: [{ orderType: "Refunded", items: [{ qty: 1, amount: 500 }] }],
        quantity: 1,
        netCents: 500,
      },
    ];
    const { sql, checkCount } = fixtureSql(cases);
    const rows: AthenaQueryRow[] = [];
    const result = await streamAthenaQueryRows(
      sql,
      async (batch) => {
        rows.push(...batch);
      },
      { timeoutMs: 100_000 },
    );
    assert.equal(
      result.dataScannedBytes,
      0,
      "Fixtures must not scan source tables",
    );
    const coverage = rows.filter((row) => row.row_type === "coverage");
    assert.equal(coverage.length, 1);
    assert.equal(Number(coverage[0].check_count), checkCount);
    assert.equal(Number(coverage[0].item_check_count), checkCount);
    assert.equal(Number(coverage[0].source_conflict), 0);
    const totals = rows.filter((row) => row.row_type === "item");
    assert.equal(totals.length, cases.length);
    for (const [index, expected] of cases.entries()) {
      const matches = totals.filter(
        (row) => Number(row.selection_index) === index,
      );
      assert.equal(matches.length, 1, expected.label);
      assert.equal(
        Number(matches[0].quantity),
        expected.quantity,
        `${expected.label}: units`,
      );
      assert.equal(
        Number(matches[0].net_sales_cents),
        expected.netCents,
        `${expected.label}: money`,
      );
      assert.equal(
        Number(matches[0].adjustment_unresolved),
        expected.unresolved ? 1 : 0,
        `${expected.label}: gate`,
      );
    }
    context.diagnostic(
      `Athena ${result.queryExecutionId}: ${cases.length} cases, ${checkCount} covered checks, zero source bytes scanned`,
    );
  },
);
