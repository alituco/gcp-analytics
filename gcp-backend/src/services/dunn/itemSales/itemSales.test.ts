import assert from "node:assert/strict";
import test from "node:test";
import {
  AthenaClient,
  StartQueryExecutionCommand,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
} from "@aws-sdk/client-athena";
import { pool } from "../../../config/db";
import {
  assembleItemSalesRows,
  buildDunnItemSalesCsv,
  itemSalesRowsToCsv,
} from "./itemSales.service";
import { buildItemSalesCatalogSql, buildItemSalesExportSql } from "./queries";
import { centralToday, validateExport, validateItems } from "./validation";
import type { ItemSalesExportInput, ItemSelection } from "./types";

const selected: ItemSelection = {
  itemId: "123",
  itemName: "Blueberry Muffin",
  buttonNames: ["Blueberry Muffin"],
};
const input: ItemSalesExportInput = {
  startDate: "2026-10-01",
  endDate: "2026-10-01",
  storeIds: [42],
  items: [selected],
};
const coverage = {
  row_type: "coverage",
  store_id: "42",
  business_date: "2026-10-01",
  check_count: "12",
  item_check_count: "12",
  source_conflict: "0",
};
const total = {
  row_type: "item",
  store_id: "42",
  business_date: "2026-10-01",
  selection_index: "0",
  quantity: "3",
  net_sales_cents: "1250",
  adjustment_unresolved: "0",
};
const daily = [
  { storeId: 42, businessDate: "2026-10-01", transactions: 12, netSales: 100 },
];
const source = { ...input, sourceThroughDate: "2026-10-30" };

test("export covers open and closed receipts using only the latest whole check and its exact source file", () => {
  const sql = buildItemSalesExportSql(source);
  const ranked = sql.slice(
    sql.indexOf("ranked_source_checks AS"),
    sql.indexOf("latest_source_checks AS"),
  );
  assert.match(ranked, /ROW_NUMBER\(\) OVER/);
  assert.doesNotMatch(ranked, /check_status = 'Closed'/);
  assert.doesNotMatch(
    sql.slice(sql.indexOf("scoped_checks AS"), sql.indexOf("scoped_items AS")),
    /check_status/,
  );
  assert.match(sql, /i\.source_key=c\.check_source_key/);
  assert.match(sql, /d\.source_key=c\.check_source_key/);
  assert.match(sql, /dt BETWEEN '2026-10-01' AND '2026-10-30'/);
  assert.match(
    sql,
    /busi_date BETWEEN DATE '2026-10-01' AND DATE '2026-10-01'/,
  );
  assert.equal((sql.match(/END\) IN \(42\)/g) ?? []).length, 3);
  assert.throws(
    () => buildItemSalesExportSql({ ...source, storeIds: [] }),
    /stores/,
  );
});

test("physical line dedup retains distinct JNs and excludes JN0 shadows, without excluding child/free/signed items", () => {
  const sql = buildItemSalesExportSql(source);
  assert.match(
    sql,
    /DENSE_RANK\(\) OVER\(PARTITION BY store_id_num,busi_date,check_key,order_key,timeslip_key,item_jn/,
  );
  assert.match(
    sql,
    /SELECT DISTINCT \* FROM ranked_lines WHERE physical_rank=1/,
  );
  assert.match(sql, /candidate\.item_jn='0' AND EXISTS/);
  assert.match(sql, /real_item\.item_jn<>'0'/);
  assert.match(sql, /SUM\(l\.quantity\)/);
  assert.match(sql, /SUM\(l\.net_sales_cents\)/);
  assert.doesNotMatch(
    sql.slice(0, sql.indexOf(" void_entries AS")),
    /WHERE[^;]*\b(?:qty|amount|quantity)\s*>\s*0/,
  );
  assert.doesNotMatch(sql, /WHERE\s+(?:\w+\.)?parent_jn IS NULL/i);
  assert.match(sql, /ticketDiscount/);
  assert.match(sql, /itemDiscount/);
  assert.match(sql, /JSON_EXTRACT\(d\.check_json,'\$\.voids'\)/);
  assert.match(sql, /JSON_EXTRACT\(d\.check_json,'\$\.comps'\)/);
});

test("exact source aliases preserve whitespace and apostrophes; IDs alone never match arbitrary variants", () => {
  const selection = {
    itemId: "123",
    itemName: "Chef's muffin",
    buttonNames: [" Chef's Muffin "],
  };
  assert.deepEqual(validateItems([selection]), [selection]);
  const sql = buildItemSalesExportSql({
    ...source,
    items: [
      selection,
      { itemId: "999", itemName: "Future pilot", buttonNames: [] },
    ],
  });
  assert.match(sql, /\(0,'123',' Chef''s Muffin '\)/);
  assert.doesNotMatch(sql, /\(1,'999'/);
  assert.match(sql, /l\.item_id=s\.item_id AND l\.item_name=s\.item_name/);
  assert.doesNotMatch(sql, /TRIM\(COALESCE\(i\.button_name/);
  assert.throws(
    () => validateItems([selected, { ...selected, itemName: "Another label" }]),
    /selected more than once/,
  );
  assert.throws(
    () => validateItems([selected, { ...selected, buttonNames: [] }]),
    /selected more than once/,
  );
  assert.equal(
    validateItems([
      selected,
      { ...selected, itemName: "Large muffin", buttonNames: ["Large Muffin"] },
    ]).length,
    2,
  );
});

test("only the exact Croissant bread selection requests receipt defaults", () => {
  function sql(itemId: string, buttonNames: string[]) {
    return buildItemSalesExportSql({
      ...source,
      items: [{ itemId, itemName: "Croissant", buttonNames }],
    });
  }
  assert.match(sql("4128", ["Croissant"]), /\$\.tacitItems/);
  for (const [id, names] of [
    ["2778", []],
    ["2778", ["Croissant"]],
    ["4128", []],
    ["4128", ["NoCroissant"]],
    ["3940", ["CroissantButter"]],
  ] as const) {
    assert.doesNotMatch(sql(id, [...names]), /\$\.tacitItems/);
  }
});

test("catalog includes exact ID and name variants, bounded results and escaped search text", () => {
  const sql = buildItemSalesCatalogSql({
    ...source,
    search: "chef's",
    ids: ["123"],
  });
  assert.match(sql, /button_name AS item_name/);
  assert.match(sql, /'chef''s'/);
  assert.match(sql, /CAST\(item_id AS varchar\) IN \('123'\)/);
  assert.match(sql, /GROUP BY 1,2/);
  assert.match(sql, /LIMIT 201/);
  assert.match(sql, /LOWER\(TRIM\(c.check_status\)\) = 'closed'/);
});

test("open receipts count toward DSR coverage without making genuinely missing receipts available", () => {
  const sourceDay = { ...daily[0]!, transactions: 212 };
  const received = { ...coverage, check_count: "212", item_check_count: "212" };
  const available = assembleItemSalesRows(
    input,
    [received, total],
    [sourceDay],
    "2026-10-01",
  )[0]!;
  assert.equal(available.quantity, 3);
  assert.equal(available.dataStatus, "available");

  for (const incomplete of [
    { ...received, check_count: "211", item_check_count: "211" },
    { ...received, item_check_count: "211" },
  ]) {
    const row = assembleItemSalesRows(
      input,
      [incomplete, total],
      [sourceDay],
      "2026-10-01",
    )[0]!;
    assert.equal(row.quantity, null);
    assert.equal(row.dataStatus, "incomplete_item_data");
  }
});

test("export preserves signed and free quantities, and does not multiply extended revenue by quantity", () => {
  const rows = assembleItemSalesRows(
    input,
    [coverage, total],
    daily,
    "2026-10-01",
  );
  assert.equal(rows[0]?.quantity, 3);
  assert.equal(rows[0]?.netSalesCents, 1250);
  const signed = assembleItemSalesRows(
    input,
    [coverage, { ...total, quantity: "-0.5", net_sales_cents: "-200" }],
    daily,
    "2026-10-01",
  );
  assert.equal(signed[0]?.quantity, -0.5);
  assert.equal(signed[0]?.netSalesCents, -200);
  const free = assembleItemSalesRows(
    input,
    [coverage, { ...total, quantity: "2", net_sales_cents: "0" }],
    daily,
    "2026-10-01",
  );
  assert.equal(free[0]?.quantity, 2);
  assert.equal(free[0]?.netSalesCents, 0);
});

test("a proven available day with no selected sale is zero; missing interior/future days are blank", () => {
  const rows = assembleItemSalesRows(
    { ...input, endDate: "2026-10-04" },
    [coverage],
    [
      ...daily,
      {
        ...daily[0]!,
        businessDate: "2026-10-03",
        transactions: 0,
        netSales: 0,
      },
    ],
    "2026-10-03",
  );
  assert.deepEqual(
    rows.map((row) => [row.businessDate, row.quantity, row.dataStatus]),
    [
      ["2026-10-01", 0, "available"],
      ["2026-10-02", null, "missing_store_data"],
      ["2026-10-03", 0, "available"],
      ["2026-10-04", null, "not_yet_available"],
    ],
  );
});

test("incomplete sources, conflicting physical records and unattributed check adjustments cannot masquerade as valid totals", () => {
  for (const [sourceCoverage, sourceTotal, expected] of [
    [{ ...coverage, item_check_count: "11" }, total, "incomplete_item_data"],
    [
      { ...coverage, check_count: "11", item_check_count: "11" },
      total,
      "incomplete_item_data",
    ],
    [{ ...coverage, source_conflict: "1" }, total, "source_conflict"],
    [
      coverage,
      { ...total, adjustment_unresolved: "1" },
      "unresolved_adjustment",
    ],
  ] as const) {
    const row = assembleItemSalesRows(
      input,
      [sourceCoverage, sourceTotal],
      daily,
      "2026-10-01",
    )[0]!;
    assert.equal(row.dataStatus, expected);
    assert.equal(row.quantity, null);
    assert.equal(row.netSalesCents, null);
  }
  const pending = assembleItemSalesRows(
    {
      ...input,
      items: [{ itemId: "999", itemName: "Future pilot", buttonNames: [] }],
    },
    [coverage],
    daily,
    "2026-10-01",
  )[0]!;
  assert.equal(pending.dataStatus, "unverified_item");
  assert.equal(pending.quantity, null);
});

test("bad or unexpected source results fail the entire export", () => {
  assert.throws(
    () =>
      assembleItemSalesRows(
        input,
        [coverage, { ...total, store_id: "99" }],
        daily,
        "2026-10-01",
      ),
    /outside the export scope/,
  );
  assert.throws(
    () =>
      assembleItemSalesRows(
        input,
        [coverage, total, total],
        daily,
        "2026-10-01",
      ),
    /duplicate item totals/,
  );
  assert.throws(
    () =>
      assembleItemSalesRows(
        input,
        [coverage, { ...total, quantity: "NaN" }],
        daily,
        "2026-10-01",
      ),
    /Invalid source/,
  );
  assert.throws(
    () =>
      assembleItemSalesRows(
        input,
        [coverage, { ...total, net_sales_cents: "1.5" }],
        daily,
        "2026-10-01",
      ),
    /safe currency precision/,
  );
});

test("receipt review keeps confirmed quantity and net sales independently in the CSV", () => {
  for (const [quantity, cents, quantityChecks, netChecks, status] of [
    [8, 5117, 1, 1, "unresolved_adjustment"],
    [9, 5117, 0, 1, "unresolved_adjustment"],
    [8, 5634, 1, 0, "unresolved_adjustment"],
    [0, 0, 1, 1, "unresolved_adjustment"],
    [9, 5634, 0, 0, "available"],
  ] as const) {
    const scopedTotal = {
      ...total,
      quantity: String(quantity),
      net_sales_cents: String(cents),
      quantity_review_checks: String(quantityChecks),
      net_review_checks: String(netChecks),
    };
    const row = assembleItemSalesRows(
      input,
      [coverage, scopedTotal],
      daily,
      input.endDate,
    )[0]!;
    assert.equal(row.dataStatus, status);
    assert.deepEqual(
      [
        row.quantity,
        row.netSalesCents,
        row.quantityReviewChecks,
        row.netReviewChecks,
      ],
      [quantity, cents, quantityChecks, netChecks],
    );
    const [header, line] = itemSalesRowsToCsv([row]).trimEnd().split("\r\n");
    assert.equal(
      header,
      "business_date,store_number,store_name,item_id,item_name,quantity_sold,net_item_sales,data_status,quantity_review_checks,net_review_checks",
    );
    assert.deepEqual(line!.split(",").slice(-5), [
      String(quantity),
      (cents / 100).toFixed(2),
      status,
      String(quantityChecks),
      String(netChecks),
    ]);
  }
});

test("missing item coverage still blanks both totals and review counts", () => {
  const [row] = assembleItemSalesRows(
    input,
    [
      { ...coverage, item_check_count: "11" },
      { ...total, quantity_review_checks: "0", net_review_checks: "1" },
    ],
    daily,
    input.endDate,
  );
  assert.equal(row!.dataStatus, "incomplete_item_data");
  assert.deepEqual(
    [
      row!.quantity,
      row!.netSalesCents,
      row!.quantityReviewChecks,
      row!.netReviewChecks,
    ],
    [null, null, null, null],
  );
});

test("incomplete or invalid receipt review counts cannot masquerade as complete", () => {
  for (const counts of [
    { quantity_review_checks: "0" },
    { quantity_review_checks: "1.5", net_review_checks: "0" },
    { quantity_review_checks: "0", net_review_checks: "-1" },
  ] as Record<string, string>[]) {
    assert.throws(
      () =>
        assembleItemSalesRows(
          input,
          [coverage, { ...total, ...counts }],
          daily,
          input.endDate,
        ),
      /receipt review count/,
    );
  }
});

test("CSV handles commas, quotes, formula text, negative numeric values and missing numbers", () => {
  const row = assembleItemSalesRows(
    input,
    [coverage, { ...total, quantity: "-0.5", net_sales_cents: "-200" }],
    daily,
    "2026-10-01",
  )[0]!;
  const csv = itemSalesRowsToCsv([
    { ...row, storeName: 'A, "B"', itemName: '=HYPERLINK("x")' },
    {
      ...row,
      quantity: null,
      netSalesCents: null,
      quantityReviewChecks: null,
      netReviewChecks: null,
      dataStatus: "missing_store_data",
    },
  ]);
  assert.match(csv, /"A, ""B"""/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /,-0\.5,-2\.00,available,0,0\r\n/);
  assert.match(csv, /,,,missing_store_data,,\r\n/);
});

test("date, size and store bounds stop malformed and unbounded requests", () => {
  assert.throws(
    () => validateExport({ ...input, startDate: "2026-02-30" }),
    /Start date/,
  );
  assert.throws(
    () => validateExport({ ...input, startDate: "2025-01-01" }),
    /currently begin/,
  );
  assert.throws(() => validateExport({ ...input, storeIds: [] }), /stores/);
  const items = Array.from({ length: 250 }, (_, index) => ({
    itemId: String(index),
    itemName: String(index),
    buttonNames: [String(index)],
  }));
  assert.throws(
    () =>
      validateExport({
        ...input,
        endDate: "2026-10-03",
        storeIds: Array.from({ length: 500 }, (_, i) => i + 1),
        items,
      }),
    /rows/,
  );
  assert.equal(centralToday(new Date("2026-10-30T03:00:00Z")), "2026-10-29");
});

test("many long aliases are rejected before exceeding the Athena query byte limit", () => {
  const items = Array.from({ length: 10 }, (_, item) => ({
    itemId: String(item),
    itemName: String(item),
    buttonNames: Array.from(
      { length: 100 },
      (_, alias) => `${alias} ${"x".repeat(290)}`,
    ),
  }));
  assert.throws(
    () => buildItemSalesExportSql({ ...source, items }),
    /Choose fewer items or aliases/,
  );
});

test("selected item voids subtract units and amount once; unrelated void IDs never join", () => {
  const sql = buildItemSalesExportSql(source);
  assert.match(
    sql,
    /selected_check_totals AS \([\s\S]*SUM\(l\.quantity\) AS quantity/,
  );
  assert.match(sql, /quantity-COALESCE\(void_quantity,0\)/);
  assert.match(
    sql,
    /net_sales_cents-COALESCE\(reconciled_net_void,void_cents,0\)/,
  );
  assert.match(sql, /LEFT JOIN void_by_item v[\s\S]*AND v\.item_id=n\.item_id/);
  assert.match(sql, /JSON_FORMAT\(JSON_EXTRACT\(d\.check_json,'\$\.voids'\)\)/);
});

test("unreconciled discounts, invalid amounts and ambiguous voids remain unresolved", () => {
  const sql = buildItemSalesExportSql(source);
  assert.match(sql, /invalid_void>0/);
  assert.match(sql, /name_count<>1/);
  assert.match(sql, /quantity<void_quantity/);
  assert.match(sql, /quantity<0/);
  assert.match(sql, /gross_sales_cents<void_cents/);
  assert.match(
    sql,
    /net_sales_cents<>gross_sales_cents[^\n]*reconciled_net_void IS NULL/,
  );
  assert.match(sql, /unknown_item_void>0/);
  assert.match(
    sql,
    /void_quantity IS NULL OR NOT IS_FINITE\(void_quantity\) OR void_quantity<0 OR void_cents IS NULL OR void_cents<0/,
  );
});

test("explicitly empty zero-value check documents count toward coverage without hiding nonempty missing checks", () => {
  const sql = buildItemSalesExportSql(source);
  assert.match(
    sql,
    /JSON_ARRAY_LENGTH\(JSON_EXTRACT\(d\.check_json,'\$\.items'\)\)\)=0/,
  );
  assert.match(
    sql,
    /TRY_CAST\(d\.net_sales AS bigint\)=0 AND TRY_CAST\(d\.gross_amount AS bigint\)=0/,
  );
  assert.match(sql, /k\.check_key IS NOT NULL OR c\.confirmed_empty=1/);
  assert.match(
    sql,
    /CAST\(c\.checks_accounted_for AS varchar\) AS item_check_count/,
  );
});

test("Dunn exports use a 210-second query deadline and log scope and stages under the same request ID", async (t) => {
  const timeouts = t.mock.method(AbortSignal, "timeout");
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  t.mock.method(AthenaClient.prototype, "send", async (command: unknown) => {
    if (command instanceof StartQueryExecutionCommand)
      return { QueryExecutionId: "export-id" };
    if (command instanceof GetQueryExecutionCommand)
      return { QueryExecution: { Status: { State: "SUCCEEDED" } } };
    assert.ok(command instanceof GetQueryResultsCommand);
    return {};
  });
  const logs = t.mock.method(console, "info", () => {});
  const result = await buildDunnItemSalesCsv(input, {
    requestId: "scope-test",
    savedGroup: { id: 5, version: 2 },
    signal: new AbortController().signal,
  });
  assert.equal(result.rowCount, 1);
  assert.ok(timeouts.mock.calls.some((call) => call.arguments[0] === 210_000));
  const events = logs.mock.calls.map((call) => JSON.parse(call.arguments[1]));
  assert.deepEqual(
    events.map((event) => event.stage),
    [
      "start",
      "coverage_complete",
      "athena_submitted",
      "athena_succeeded",
      "result_pages_complete",
      "csv_complete",
    ],
  );
  assert.ok(
    events.every(
      (event) => event.requestId === "scope-test" && event.stageMs >= 0,
    ),
  );
  assert.deepEqual(events[0].itemIds, ["123"]);
  assert.deepEqual(events[0].storeIds, [42]);
  assert.deepEqual(events[0].group, { id: 5, version: 2 });
  assert.equal(events[2].queryExecutionId, "export-id");
});
