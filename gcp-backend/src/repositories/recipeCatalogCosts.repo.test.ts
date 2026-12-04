import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  getCatalogCostContext,
  getCatalogRecipeCostSummaries,
  getCatalogRecipeCost,
} from "./recipeCatalogCosts.repo";
const row = {
  id: "cost-id",
  run_id: "run-id",
  recipe_id: "recipe-id",
  location_id: "117",
  status: "supported",
  basis: "menu_definition",
  total_cost: "0.520000",
  known_subtotal: "0.520000",
  purchase_start: "2026-09-21",
  purchase_end: "2026-09-27",
  assumptions: ["One cup"],
  issues: [],
  operations_approval: "Pending",
};
test("cost locations use one latest active-definition run and default to numeric location order", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.match(sql, /definition\.id = run.definition_import_id/);
    assert.match(sql, /definition.status = 'active'/);
    assert.deepEqual(values, ["mooyah"]);
    return {
      rows: [
        { run_id: "run", location_id: "117", location_name: "Store 117" },
        { run_id: "run", location_id: "29", location_name: "Store 29" },
      ],
    };
  });
  assert.equal(
    (await getCatalogCostContext("mooyah")).selectedLocationId,
    "29",
  );
  assert.equal(
    (await getCatalogCostContext("mooyah", "unavailable")).selectedLocationId,
    "unavailable",
  );
});
test("unpriced brands and missing locations never query or borrow costs", async (t) => {
  t.mock.method(pool, "query", () => {
    throw new Error("must not query");
  });
  assert.deepEqual(await getCatalogCostContext("dunn_brothers"), {
    costLocations: [],
    selectedLocationId: null,
    runId: null,
  });
  assert.equal(
    (await getCatalogRecipeCostSummaries("mooyah", null, "117", ["recipe-id"]))
      .size,
    0,
  );
});
test("summary costs bind brand, run, location and definition without raw source payloads", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.match(sql, /recipe.source_import_id = run.definition_import_id/);
    assert.doesNotMatch(
      sql,
      /cost\.source_data\s*(?:,|AS|FROM)|source_snapshot/,
    );
    assert.match(sql, /\{evidence,assumptionBased\}/);
    assert.deepEqual(values, ["mooyah", "run-id", "117", ["recipe-id"]]);
    return { rows: [{ ...row, source_data: { private: true } }] };
  });
  const costs = await getCatalogRecipeCostSummaries("mooyah", "run-id", "117", [
    "recipe-id",
  ]);
  assert.deepEqual(costs.get("recipe-id"), {
    runId: "run-id",
    status: "good_estimate",
    complete: true,
    total: "0.520000",
    knownSubtotal: "0.520000",
    scope: "menu_inputs",
    purchaseStart: "2026-09-21",
    purchaseEnd: "2026-09-27",
    assumptionBased: false,
    baseMixOnly: false,
    appliedAssumptionIds: [],
  });
});
test("assumption summaries preserve usable draft totals and expose only reviewed marker fields", async (t) => {
  t.mock.method(pool, "query", async () => ({
    rows: [
      {
        ...row,
        status: "draft",
        assumption_based: true,
        base_mix_only: true,
        applied_assumption_ids: ["mix-density-v1", 123, ""],
        source_data: { evidence: { private: "not public" } },
      },
    ],
  }));
  const costs = await getCatalogRecipeCostSummaries("mooyah", "run-id", "117", [
    "recipe-id",
  ]);
  const cost = costs.get("recipe-id");
  assert.equal(cost?.complete, true);
  assert.equal(cost?.total, "0.520000");
  assert.equal(cost?.status, "needs_information");
  assert.equal(cost?.assumptionBased, true);
  assert.equal(cost?.baseMixOnly, true);
  assert.deepEqual(cost?.appliedAssumptionIds, ["mix-density-v1"]);
  assert.equal(JSON.stringify(cost).includes("not public"), false);
});
test("detail preserves partial missing costs, leading-zero SKU and selected receipt only", async (t) => {
  let queries = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    queries++;
    if (queries === 1)
      return {
        rows: [
          { run_id: "run-id", location_id: "117", location_name: "Store 117" },
        ],
      };
    if (queries === 2) {
      assert.deepEqual(values, ["mooyah", "run-id", "117", "recipe-id"]);
      return {
        rows: [
          {
            ...row,
            status: "incomplete",
            total_cost: null,
            known_subtotal: "0.062113",
            assumption_based: true,
            base_mix_only: true,
            applied_assumption_ids: ["nested-portion-v1"],
          },
        ],
      };
    }
    assert.deepEqual(values, ["mooyah", "cost-id"]);
    assert.match(sql, /product.brand_key = line.brand_key/);
    assert.match(sql, /matched.brand_key = line.brand_key/);
    assert.match(sql, /matched.id = line.product_id OR/);
    assert.match(
      sql,
      /matched.supplier = line.supplier AND line.product_skus \? matched.sku/,
    );
    assert.doesNotMatch(sql, /ILIKE|lower\(matched|matched\.name\s*=/);
    return {
      rows: [
        {
          component_id: "component-id",
          source_position: 1,
          source_id: "1001",
          description: "Sauce",
          quantity: "1",
          unit: "oz",
          cost: null,
          known_subtotal: "0.062113",
          supplier: "Sysco",
          product_skus: ["0377384"],
          product_name: "Ranch",
          product_names: null,
          products: [
            {
              productId: "product-uuid",
              supplier: "Sysco",
              sku: "0377384",
              name: "Ranch",
              pack: "4 x 8 CT",
            },
            {
              productId: "second-product-uuid",
              supplier: "Sysco",
              sku: "0012345",
              name: "Second exact SKU",
              pack: null,
            },
          ],
          assumptions: null,
          issues: ["Missing ingredient price"],
          assumption_based: true,
          base_mix_only: true,
          applied_assumption_ids: ["nested-portion-v1"],
          private: "secret",
        },
      ],
    };
  });
  const cost = await getCatalogRecipeCost("mooyah", "recipe-id", "117");
  assert.equal(cost?.complete, false);
  assert.equal(cost?.total, null);
  assert.equal(cost?.knownSubtotal, "0.062113");
  assert.equal(cost?.lines[0]?.sku, "0377384");
  assert.deepEqual(
    cost?.lines[0]?.products.map((product) => product.sku),
    ["0377384", "0012345"],
  );
  assert.equal(cost?.lines[0]?.knownSubtotal, "0.062113");
  assert.equal(cost?.assumptionBased, true);
  assert.equal(cost?.baseMixOnly, true);
  assert.deepEqual(cost?.appliedAssumptionIds, ["nested-portion-v1"]);
  assert.equal(cost?.lines[0]?.assumptionBased, true);
  assert.equal(cost?.lines[0]?.baseMixOnly, true);
  assert.deepEqual(cost?.lines[0]?.appliedAssumptionIds, ["nested-portion-v1"]);
  assert.equal(JSON.stringify(cost).includes("secret"), false);
});
