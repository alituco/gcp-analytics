import assert from "node:assert/strict";
import test from "node:test";
import { assembleItemSalesRows, itemSalesRowsToCsv } from "./itemSales.service";
import { mappedComponents } from "./mappedSelections";
import { buildItemSalesExportSql } from "./queries";
import { validateItems } from "./validation";
import { getXformityRule } from "./xformityRegistry";

function product(code: string) {
  const rule = getXformityRule(code)!;
  return {
    itemId: "xf:" + code,
    itemName: rule.name,
    buttonNames: [rule.name],
  };
}
const scope = {
  storeIds: [23],
  startDate: "2026-10-19",
  endDate: "2026-10-19",
  sourceThroughDate: "2026-12-08",
};
const rawCookie = {
  itemId: "3047",
  itemName: "ChocolateChunkCookie",
  buttonNames: ["ChocolateChunkCookie"],
};

test("mapped components use the exact receipt aliases, included defaults and package parents", () => {
  const components = mappedComponents([
    product("3047"),
    product("2778"),
    product("4569"),
    rawCookie,
  ]);
  assert.deepEqual(
    components.filter((c) => c.index === 0).map((c) => [c.itemId, ...c.names]),
    [
      ["3047", "ChocolateChunkCookie"],
      ["4709", "ChocolateChunkCookie"],
    ],
  );
  assert.deepEqual(
    components.filter((c) => c.index === 1).map((c) => [c.itemId, c.implicit]),
    [
      ["4128", false],
      ["4128", true],
    ],
  );
  const muffins = components.filter((c) => c.index === 2);
  assert.deepEqual(
    muffins.map((c) => c.itemId),
    ["4578", "4791", "4803", "6634"],
  );
  assert.ok(muffins.every((c) => c.parentIds.join(",") === "3270,4829,4835"));
  assert.deepEqual(
    components.filter((c) => c.index === 3).map((c) => c.itemId),
    ["3047"],
  );
  const sql = buildItemSalesExportSql({
    ...scope,
    items: [product("4569"), product("2778"), rawCookie],
  });
  assert.match(sql, /p\[1\]=l\.parent_jn AND CONTAINS\(s\.parent_ids,p\[2\]\)/);
  assert.match(sql, /ARRAY_EXCEPT\(l\.default_ids,l\.explicit_ids\)/);
});

test("fractional shot rules use the measured portion and round once per product, store and day", () => {
  const shots = mappedComponents([product("2858")]);
  assert.equal(
    shots.find((c) => c.names.includes("HalfShotVanillaSyrup"))?.weight,
    0.5,
  );
  assert.equal(
    shots.find((c) => c.names.includes("DoubleShotVanillaSyrup"))?.weight,
    2,
  );
  const sql = buildItemSalesExportSql({ ...scope, items: [product("2858")] });
  assert.match(
    sql,
    /r\.store_id_num,r\.busi_date,s\.selection_index,[\s\S]*ROUND\(SUM\(COALESCE\(TRY_CAST\(JSON_EXTRACT_SCALAR\(line,'\$\.portionQuantity'/,
  );
  assert.match(sql, /p\.portion_unresolved/);
  assert.doesNotMatch(
    buildItemSalesExportSql({ ...scope, items: [rawCookie] }),
    /portion_receipts|package_parents/,
  );
});

test("the requested identities are unique, server-validated, and cannot inject source aliases", () => {
  const bread = product("2778");
  assert.equal(
    validateItems([{ ...bread, itemName: "other label" }])[0].itemName,
    "Croissant",
  );
  assert.throws(() =>
    validateItems([{ ...bread, buttonNames: ["different alias"] }]),
  );
  assert.throws(() => validateItems([bread, bread]));
  assert.deepEqual(
    validateItems([{ ...bread, buttonNames: [] }])[0].buttonNames,
    [],
  );
  assert.doesNotThrow(() => validateItems([product("3047"), rawCookie]));
  assert.doesNotThrow(() =>
    validateItems([
      { itemId: "xf:99999999", itemName: "Pending", buttonNames: [] },
    ]),
  );
  assert.throws(() =>
    validateItems([
      { itemId: "xf:99999999", itemName: "Pending", buttonNames: ["Injected"] },
    ]),
  );
});

test("CSV exports public codes, labels the source of mixed selections, and preserves unverified blanks", () => {
  const pending = {
    itemId: "xf:99999999",
    itemName: "Pending",
    buttonNames: [],
  };
  const input = {
    ...scope,
    items: [product("3047"), rawCookie, pending, product("2858")],
  };
  const day = {
    storeId: 23,
    businessDate: scope.startDate,
    transactions: 1,
    netSales: 1,
  };
  const coverage = {
    store_id: "23",
    business_date: day.businessDate,
    row_type: "coverage",
    source_conflict: "0",
    check_count: "1",
    item_check_count: "1",
  };
  const item = {
    store_id: "23",
    business_date: day.businessDate,
    row_type: "item",
    selection_index: "0",
    quantity: "5",
    net_sales_cents: "1200",
    quantity_review_checks: "0",
    net_review_checks: "0",
  };
  const rows = assembleItemSalesRows(
    input,
    [
      coverage,
      item,
      { ...item, selection_index: "1", quantity: "3" },
      { ...item, selection_index: "3", portion_unresolved: "1" },
    ],
    [day],
    scope.sourceThroughDate,
  );
  assert.deepEqual(
    rows.map((r) => [r.itemId, r.itemName, r.quantity, r.dataStatus]),
    [
      ["3047", "Cookie Chocolate Chunk", 5, "available"],
      ["3047", rawCookie.itemName, 3, "available"],
      ["99999999", "Pending", null, "unverified_item"],
      ["2858", "Vanilla Syrup", null, "unresolved_portion"],
    ],
  );
  const csv = itemSalesRowsToCsv(rows).trimEnd().split("\r\n");
  assert.match(csv[0], /,code_system$/);
  assert.match(
    csv[1],
    /,3047,Cookie Chocolate Chunk,5,12\.00,available,0,0,xformity$/,
  );
  assert.match(csv[2], /,plum$/);
  assert.doesNotMatch(csv.join("\n"), /xf:/);
  assert.doesNotMatch(itemSalesRowsToCsv([rows[1]]), /code_system/);
});
