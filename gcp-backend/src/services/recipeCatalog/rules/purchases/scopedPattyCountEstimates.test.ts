import assert from "node:assert/strict";
import test from "node:test";
import approved from "./scopedPattyCountEstimates.v1.json";
import {
  scopedPattyPurchase,
  type ScopedPattySourceRow,
} from "./scopedPattyCountEstimates";
import { loadScopedPattyPurchases } from "../../../../repositories/recipeCatalogScopedPattyPurchases.repo";
import {
  calculateRecipeCostHistory,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

const recipe = (sourceId = "213"): HistoryRecipe => ({
  id: "recipe",
  sourceId,
  name: "Extra patty",
  kind: "menu",
  components: [
    {
      id: "beef-line",
      name: "Beef",
      quantity: "3.8",
      unit: "oz",
      sourceQuantity: "3.8",
      sourceUnit: "oz",
      ingredientId: "beef",
      ingredientSourceId: "1008",
      childId: null,
    },
  ],
});
function source(
  storeId: string,
  sku: string,
  spend = "100",
  cases = "1",
  date = "2026-10-22",
): ScopedPattySourceRow {
  const product = approved.products.find((candidate) => candidate.sku === sku)!;
  const rule = approved.rules.find(
    (candidate) => candidate.storeId === storeId,
  )!;
  return {
    date,
    store_id: rule.storeLabels[1],
    sku,
    supplier: "Sysco",
    dc: "SYSCO - REVIEWED DC",
    pack: `${product.pattiesPerCase} x ${product.pattyWeightOz} OZ`,
    status: "unmatched_product",
    spend,
    cases,
    reported_case_price: String(Number(spend) / Number(cases)),
    description: product.description,
    upc: product.gtin,
  };
}
function purchase(
  storeId: string,
  sku: string,
  spend = "100",
  cases = "1",
  date = "2026-10-22",
) {
  return scopedPattyPurchase(source(storeId, sku, spend, cases, date), "beef")!;
}
const bounds = { sourceStart: "2025-01-01", sourceEnd: "2026-10-22" };

test("all five approved stores price one purchased patty from available approved SKUs", () => {
  for (const rule of approved.rules) {
    for (const menuId of rule.menuRecipeIds) {
      const rows = rule.supplierSkus.map((sku) => purchase(rule.storeId, sku));
      assert.ok(rows.every(Boolean));
      const expected =
        (rows.length * 100) /
        rule.supplierSkus.reduce(
          (count, sku) =>
            count +
            Number(
              approved.products.find((p) => p.sku === sku)!.pattiesPerCase,
            ),
          0,
        );
      const result = calculateRecipeCostHistory(
        "recipe",
        [recipe(menuId)],
        rows,
        true,
        bounds,
      );
      const summary = result.histories[0].summary;
      assert.ok(
        Math.abs(summary.total! - expected) < 1e-12,
        `${rule.storeId}/${menuId}`,
      );
      assert.ok(summary.assumptions.some((note) => note.includes(rule.id)));
      assert.deepEqual(summary.opsConfirmations, []);
      assert.equal(summary.componentCosts[0].cost, summary.total);
      const subset = calculateRecipeCostHistory(
        "recipe",
        [recipe(menuId)],
        rows.slice(0, 1),
        true,
        bounds,
      );
      assert.ok(
        Math.abs(
          subset.histories[0].summary.total! -
            100 /
              Number(
                approved.products.find((p) => p.sku === rule.supplierSkus[0])!
                  .pattiesPerCase,
              ),
        ) < 1e-12,
        "a missing approved SKU does not suppress observed approved prices",
      );
    }
  }
});

test("latest SKU prices replace older counts without double counting ordinary rows or other stores", () => {
  const rows: MonthlyPurchase[] = [
    purchase("340", "7236418", "54", "1", "2025-06-01"),
    purchase("340", "7236418", "54", "0.5"),
    purchase("340", "7236418", "54", "0.5"),
    purchase("340", "7495229", "256"),
    purchase("340", "7496868", "384"),
    {
      ingredient_id: "beef",
      product_id: "normal-fresh",
      month: "2026-10",
      date: "2026-10-22",
      store_id: "340:MOOYAH 340",
      pack: "128 x 3.8 OZ",
      spend: "256",
      cases: "1",
    },
    {
      ingredient_id: "beef",
      product_id: "other",
      month: "2026-10",
      date: "2026-10-22",
      store_id: "other",
      pack: "1 x 1 LB",
      spend: "10",
      cases: "1",
    },
    purchase("340", "7236418", "999", "1", "2026-10-23"),
  ];
  const before = structuredClone(rows);
  const result = calculateRecipeCostHistory(
    "recipe",
    [recipe()],
    rows,
    true,
    bounds,
  );
  const store = result.histories.find(
    (entry) => entry.storeId === "340:MOOYAH 340",
  )!;
  assert.ok(Math.abs(store.summary.total! - 748 / 310) < 1e-12);
  assert.equal(store.months.at(-1)!.total, store.summary.total);
  assert.equal(
    store.months[5].total,
    1,
    "the historical June price is not replaced by a future observation",
  );
  assert.equal(
    result.histories.find((entry) => entry.storeId === "other")!.summary.total,
    2.375,
  );
  assert.ok(
    Math.abs(
      result.histories[0].summary.total! - (758 * 3.8) / (310 * 3.8 + 16),
    ) < 1e-12,
    "all stores combines count equivalents with unchanged ordinary costs once",
  );
  assert.deepEqual(
    rows,
    before,
    "source packs, weights and prices are not mutated",
  );
});

test("unapproved recipes and changed single-patty definitions ignore all scoped evidence", () => {
  const rows = [
    purchase("340", "7236418", "54"),
    {
      ingredient_id: "beef",
      product_id: "normal",
      month: "2026-10",
      store_id: "340:MOOYAH 340",
      pack: "1 x 1 LB",
      spend: "8",
      cases: "1",
    },
  ];
  for (const change of [
    "recipe",
    "quantity",
    "effectiveQuantity",
    "unit",
    "kind",
    "extraInput",
  ] as const) {
    const root = recipe();
    if (change === "recipe") root.sourceId = "burger";
    if (change === "quantity") root.components[0].sourceQuantity = "7.6";
    if (change === "effectiveQuantity") root.components[0].quantity = "7.6";
    if (change === "unit") root.components[0].unit = "ea";
    if (change === "kind") root.kind = "prep";
    if (change === "extraInput")
      root.components.push({ ...root.components[0], id: "another" });
    assert.deepEqual(
      calculateRecipeCostHistory(root.id, [root], rows, true, bounds),
      calculateRecipeCostHistory(
        root.id,
        [root],
        rows.filter((row) => !row.scoped_patty_sku),
        true,
        bounds,
      ),
      change,
    );
  }
});

test("held source evidence requires exact reviewed store, supplier identity, pack and reconciled case prices", () => {
  const changes: ((row: ScopedPattySourceRow) => void)[] = [
    (r) => {
      r.store_id = "other";
    },
    (r) => {
      r.store_id = "187:MOOYAH.187";
    },
    (r) => {
      r.supplier = "Other";
    },
    (r) => {
      r.dc = "Other distributor";
    },
    (r) => {
      r.sku = "unknown";
    },
    (r) => {
      r.pack = "54 x 5 OZ";
    },
    (r) => {
      r.description = "Different patty";
    },
    (r) => {
      r.upc = "00000000000000";
    },
    (r) => {
      r.status = "identity_conflict";
    },
    (r) => {
      r.status = "pack_mismatch";
    },
    (r) => {
      r.spend = "-100";
    },
    (r) => {
      r.cases = "0";
    },
    (r) => {
      r.reported_case_price = "200";
    },
  ];
  for (const change of changes) {
    const row = source("340", "7236418");
    change(row);
    assert.equal(scopedPattyPurchase(row, "beef"), null);
  }
  for (const status of ["eligible", "unmatched_product", "pack_unverified"]) {
    const row = source("340", "7236418");
    row.status = status;
    assert.ok(scopedPattyPurchase(row, "beef"));
  }
});

test("scoped query stays read only and bounds evidence to active authorized imports", async () => {
  let calls = 0;
  const db = {
    query: async (sql: string, params: unknown[]) => {
      calls++;
      assert.match(sql, /imported.status='active'/);
      assert.match(sql, /o.import_id=ANY\(\$2::uuid\[\]\)/);
      assert.match(sql, /o.order_uom='CS'/);
      assert.match(sql, /source_end,make_date\(imported.year,12,31\)/);
      assert.doesNotMatch(sql, /INSERT|UPDATE|DELETE/);
      assert.deepEqual(params.slice(0, 2), ["mooyah", ["active"]]);
      return {
        rows: [
          source("340", "7236418"),
          { ...source("340", "7236418"), upc: "different" },
        ],
      };
    },
  } as Parameters<typeof loadScopedPattyPurchases>[3];
  assert.deepEqual(
    await loadScopedPattyPurchases("dunn", ["active"], "beef", db),
    [],
  );
  assert.deepEqual(
    await loadScopedPattyPurchases("mooyah", [], "beef", db),
    [],
  );
  const result = await loadScopedPattyPurchases(
    "mooyah",
    ["active"],
    "beef",
    db,
  );
  assert.equal(calls, 1);
  assert.equal(result.length, 1);
  assert.equal(result[0].scoped_patty_sku, "7236418");
});
