import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  getRecipeSalesReceipts,
  getRecipeSalesSources,
} from "./recipeCatalogSales.repo";
const source = {
  id: "receipt-import",
  storeId: "402",
  name: "Rockwall #356",
  startDate: "2026-03-01",
  endDate: "2026-10-19",
  partialDates: ["2026-10-19"],
  sourceSystem: "plum",
  sourceVersion: "v1",
  catalogImportId: "catalog",
};
test("receipt source availability is brand scoped and tied to the active matching POS version", async (t) => {
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    assert.deepEqual(args, ["mooyah"]);
    assert.match(sql, /catalog\.source_version=imported\.source_version/);
    assert.match(sql, /catalog\.status='active'/);
    return { rows: [source] };
  });
  assert.deepEqual(await getRecipeSalesSources("mooyah"), [source]);
});
test("only exact top-level target sales are queried and physical quantities are not multiplied again", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    if (++calls === 1) {
      assert.match(sql, /mapping\.recipe_id=\$9/);
      assert.deepEqual(args, [
        "mooyah",
        "receipt-import",
        "catalog",
        "plum",
        "402",
        "v1",
        "2026-03-01",
        "2026-10-19",
        "recipe-uuid",
      ]);
      return {
        rows: [{ id: "g", signedQuantity: "2", netSalesCents: "2400" }],
      };
    }
    assert.deepEqual(args, ["mooyah", "receipt-import", "catalog", ["g"]]);
    return {
      rows: [
        {
          groupId: "g",
          posId: "341",
          name: "Personal Fries",
          role: "side",
          contextKey: "parent:424",
          signedQuantity: "2",
          journal: "2",
        },
      ],
    };
  });
  const groups = await getRecipeSalesReceipts(
    "mooyah",
    "recipe-uuid",
    source,
    source.startDate,
    source.endDate,
  );
  assert.equal(groups[0]!.signedQuantity, 2);
  assert.equal(groups[0]!.choices[0]!.signedQuantity, 2);
});
test("no root sales causes no child-only ASP query; missing migration is an unavailable source", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async () => {
    calls++;
    return { rows: [] };
  });
  assert.deepEqual(
    await getRecipeSalesReceipts(
      "mooyah",
      "side",
      source,
      source.startDate,
      source.endDate,
    ),
    [],
  );
  assert.equal(calls, 1);
  t.mock.method(pool, "query", async () => {
    throw Object.assign(new Error("missing table"), { code: "42P01" });
  });
  assert.deepEqual(await getRecipeSalesSources("mooyah"), []);
});
