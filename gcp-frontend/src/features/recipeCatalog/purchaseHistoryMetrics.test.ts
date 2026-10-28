import assert from "node:assert/strict";
import test from "node:test";
import {
  comparablePack,
  ingredientPurchaseMetrics,
} from "./purchaseHistoryMetrics";
import type { CatalogPurchasePriceSeries } from "./types";

function series(
  id: string,
  pack: string,
  spend: string,
  status: "accepted" | "needs_review" = "accepted",
): CatalogPurchasePriceSeries {
  return {
    id,
    label: id,
    productId: id,
    ingredientId: "chicken",
    ingredientName: "Chicken",
    sku: id,
    supplier: id,
    dc: id,
    pack,
    unit: "USD / case",
    scope: "all_stores",
    mappingStatus: status,
    points: [
      {
        date: "2025-02-11",
        price: spend,
        totalSpend: spend,
        totalCases: "2",
        storeCount: 1,
        observationCount: 1,
      },
    ],
  };
}
test("ingredient history uses the same reviewed count conversion as recipes", () => {
  const s = {
    ...series("tomato", "1 x 50 PK", "60"),
    costingPack: "50 x 1 EA",
    conversionReason: "Explicit case count; no inferred yield",
  };
  const m = ingredientPurchaseMetrics([s]);
  assert.equal(m[0].unit, "each");
  assert.equal(m[0].points[0].value, 0.6);
  assert.doesNotMatch(m[0].points[0].description ?? "", /Assumption/);
  assert.deepEqual(comparablePack("2 x .5 GL"), {
    unit: "fl oz",
    quantity: 128,
  });
  assert.equal(comparablePack("1 x 20 LB")?.unit, "lb");
});

test("saved approval clears stale match uncertainty without clearing conversion assumptions", () => {
  const approved: CatalogPurchasePriceSeries = {
    ...series("approved", "2 x 5 LB", "80", "needs_review"),
    reviewDecision: "good",
    costingPack: "2 x 5 LB",
    conversionReason: "Assumption — Ops pending: estimated density",
  };
  const pending = series("pending", "2 x 5 LB", "80", "needs_review");
  const rejected: CatalogPurchasePriceSeries = {
    ...series("wrong", "2 x 5 LB", "1000"),
    reviewDecision: "bad",
  };
  const metrics = ingredientPurchaseMetrics([approved, pending, rejected]);
  const accepted = metrics.find(
    (metric) => !metric.label.includes("needs review"),
  )!;
  assert.equal(metrics.length, 2);
  assert.equal(accepted.points[0].value, 4);
  assert.match(accepted.points[0].description ?? "", /estimated density/);
  assert.doesNotMatch(accepted.label, /needs review/i);
  assert.equal(
    metrics.filter((metric) => metric.label.includes("needs review")).length,
    1,
  );
  const unknown = ingredientPurchaseMetrics([
    { ...approved, costingPack: null, pack: "1 x PAN" },
  ])[0];
  assert.match(unknown.label, /not converted/);
  assert.equal(unknown.unit, "case");
});

test("density-converted history marks the actual selected-store purchases", () => {
  const converted = {
    ...series("mix", "5 x 1 GAL", "100"),
    costingPack: "1 x 50 LB",
    conversionReason: "Assumption — Ops pending: saved mix density",
    points: [
      {
        ...series("mix", "5 x 1 GAL", "100").points[0],
        stores: [
          {
            storeId: "A",
            totalSpend: "100",
            totalCases: "2",
            observationCount: 1,
          },
        ],
      },
    ],
  };
  const observed = {
    ...series("weight", "1 x 50 LB", "200"),
    points: [
      {
        ...series("weight", "1 x 50 LB", "200").points[0],
        stores: [
          {
            storeId: "B",
            totalSpend: "200",
            totalCases: "2",
            observationCount: 1,
          },
        ],
      },
    ],
  };
  const a = ingredientPurchaseMetrics([converted, observed], "A")[0];
  const b = ingredientPurchaseMetrics([converted, observed], "B")[0];
  assert.equal(a.unit, "lb");
  assert.equal(a.points[0].value, 1);
  assert.match(
    a.points[0].description ?? "",
    /Assumption — Ops pending: saved mix density/,
  );
  assert.equal(b.points[0].value, 2);
  assert.doesNotMatch(b.points[0].description ?? "", /assumption|density/i);
});
test("pack conversion separates weight, volume and count and rejects unknown or invalid packs", () => {
  assert.deepEqual(comparablePack("2 x 5 LB"), { unit: "lb", quantity: 10 });
  assert.deepEqual(comparablePack("4 x 40 OZ"), { unit: "lb", quantity: 10 });
  assert.deepEqual(comparablePack("4 x 1 GAL"), {
    unit: "fl oz",
    quantity: 512,
  });
  assert.deepEqual(comparablePack("2 x 16 FL OZ"), {
    unit: "fl oz",
    quantity: 32,
  });
  assert.deepEqual(comparablePack("4 x 8 CT"), { unit: "each", quantity: 32 });
  assert.equal(comparablePack("1 x HOTEL PAN"), null);
  assert.equal(comparablePack("0 x 5 LB"), null);
});
test("all stores combines suppliers and packs into one quantity-weighted daily average", () => {
  const metrics = ingredientPurchaseMetrics([
    series("BEK", "2 x 5 LB", "80"),
    {
      ...series("Gordon", "4 x 40 OZ", "150"),
      points: [
        {
          ...series("Gordon", "4 x 40 OZ", "150").points[0],
          totalCases: "3",
        },
      ],
    },
  ]);
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0].unit, "lb");
  assert.deepEqual(
    metrics[0].points.map((p) => p.value),
    [4.6],
  );
  assert.equal(metrics[0].compare, false);
});
test("different dimensions, unknown packs, tentative matches and different ingredients cannot blend", () => {
  const input = [
    series("a", "2 x 5 LB", "80"),
    series("b", "2 x 5 FL OZ", "10"),
    series("c", "1 x PAN", "20"),
    series("d", "2 x 5 LB", "80", "needs_review"),
    { ...series("e", "2 x 5 LB", "80"), ingredientId: "beef" },
  ];
  assert.equal(ingredientPurchaseMetrics(input).length, 5);
  assert.equal(
    ingredientPurchaseMetrics(input).find((m) =>
      m.label.includes("needs review"),
    )?.points.length,
    1,
  );
});

test("store selection uses only that store, retains weighted averages across suppliers and omits dates without purchases", () => {
  const a = series("BEK", "2 x 5 LB", "230");
  a.points[0].totalCases = "5";
  a.points[0].stores = [
    { storeId: "141", totalSpend: "80", totalCases: "2", observationCount: 1 },
    { storeId: "164", totalSpend: "150", totalCases: "3", observationCount: 1 },
  ];
  const b = series("Gordon", "4 x 40 OZ", "60");
  b.points[0].totalCases = "1";
  b.points[0].stores = [
    { storeId: "141", totalSpend: "60", totalCases: "1", observationCount: 1 },
  ];
  b.points.push({
    ...b.points[0],
    date: "2025-02-12",
    stores: [
      {
        storeId: "164",
        totalSpend: "60",
        totalCases: "1",
        observationCount: 1,
      },
    ],
  });
  const all = ingredientPurchaseMetrics([a, b])[0];
  assert.equal(all.points[0].value, 290 / 60);
  assert.match(all.points[0].description!, /2 purchasing stores/);
  const selected = ingredientPurchaseMetrics([a, b], "141")[0];
  assert.equal(selected.points.length, 1);
  assert.equal(selected.points[0].value, 140 / 30);
  assert.match(selected.points[0].description!, /1 purchasing store/);
  assert.equal(ingredientPurchaseMetrics([a, b], "164")[0].points[0].value, 5);
  assert.equal(
    ingredientPurchaseMetrics([a, b], "missing")[0].points.length,
    0,
  );
});
