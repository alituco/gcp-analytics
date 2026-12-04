import assert from "node:assert/strict";
import test from "node:test";
import {
  approvedPurchaseConversion,
  type PurchaseConversionContext,
} from "./approvedPurchaseConversions";
import {
  calculateRecipeCostHistory,
  physicalPack,
  physicalPurchasePack,
} from "../../costing/recipeCostHistory";
const pickle: PurchaseConversionContext = {
  brandKey: "mooyah",
  ingredientSourceId: "1090",
  supplier: "Sysco",
  sku: "1537711",
  mappingStatus: "accepted",
  pack: "1 x 5 GAL",
};

test("Ops pickle yield applies to its exact pail; accepted equivalents remain marked assumptions", () => {
  const exact = approvedPurchaseConversion(pickle)!;
  assert.equal(exact.costingPack, "1 x 22 LB");
  assert.match(exact.conversionReason, /^Ops confirmed conversion/);
  assert.match(exact.conversionApproval, /^Ops confirmed/);
  const equivalent = approvedPurchaseConversion({
    ...pickle,
    supplier: "Ben E. Keith",
    sku: "680078",
  })!;
  assert.equal(equivalent.costingPack, exact.costingPack);
  assert.match(equivalent.conversionReason, /^Assumption.*Ops pending/);
  assert.equal(pickle.pack, "1 x 5 GAL", "physical pack remains unchanged");
  for (const patch of [
    { pack: "4 x 1 GAL" },
    { pack: "4 x 1.25 GAL" },
    { pack: "1 x 4 GAL" },
    { ingredientSourceId: "1089" },
    { brandKey: "dunn_brothers" },
    { mappingStatus: "needs_review" },
    { costingPack: "1 x 20 LB" },
  ])
    assert.equal(approvedPurchaseConversion({ ...pickle, ...patch }), null);
  assert.equal(
    approvedPurchaseConversion({
      ...pickle,
      supplier: "Other",
      sku: "other",
      mappingStatus: "source_match",
    }),
    null,
  );
});

test("drained conversion prices weight portions consistently across latest all-store and individual-store histories", () => {
  const graph = [
    {
      id: "recipe",
      sourceId: "224",
      name: "Pickles",
      kind: "menu",
      components: [
        {
          id: "line",
          name: "Pickles",
          quantity: "0.35",
          unit: "oz",
          ingredientId: "pickle",
          childId: null,
        },
      ],
    },
  ];
  const purchases = [
    {
      ...pickle,
      store: "A",
      price: "55",
      product: "sysco",
      date: "2026-10-22",
    },
    {
      ...pickle,
      supplier: "Ben E. Keith",
      sku: "680078",
      store: "B",
      price: "44",
      product: "bek",
      date: "2025-01-10",
    },
  ].map((p) => ({
    ingredient_id: "pickle",
    product_id: p.product,
    store_id: p.store,
    month: p.date.slice(0, 7),
    date: p.date,
    pack: p.pack!,
    spend: p.price,
    cases: "1",
    costing_pack: approvedPurchaseConversion(p)!.costingPack,
    conversion_reason: approvedPurchaseConversion(p)!.conversionReason,
    drained_pack_gallons: approvedPurchaseConversion(p)!.drainedPackGallons,
  }));
  const history = calculateRecipeCostHistory("recipe", graph, purchases, true, {
    sourceStart: "2025-01-01",
    sourceEnd: "2026-10-22",
  });
  assert.ok(
    Math.abs(history.histories[0].summary.total! - ((99 / 2) * 0.35) / 352) <
      1e-12,
  );
  assert.ok(
    Math.abs(
      history.histories.find((s) => s.storeId === "A")!.summary.total! -
        (55 * 0.35) / 352,
    ) < 1e-12,
  );
  assert.ok(
    Math.abs(
      history.histories.find((s) => s.storeId === "B")!.summary.total! -
        (44 * 0.35) / 352,
    ) < 1e-12,
  );
  // The equivalent pail actually weighs 16 lb drained on the effective date.
  // Earlier costs and the Sysco pail's confirmed 22 lb remain valid.
  const measured = calculateRecipeCostHistory(
    "recipe",
    graph,
    purchases,
    true,
    {
      sourceStart: "2025-01-01",
      sourceEnd: "2026-10-22",
      throughDate: "2026-12-02",
      measurements: [
        {
          ingredientId: "pickle",
          productId: "bek",
          purchaseUnit: "fl_oz",
          weightOz: 256 / 640,
          effectiveDate: "2026-12-02",
        },
      ],
    },
  );
  const [both, sysco, bek] = measured.histories;
  assert.ok(
    Math.abs(both.summary.total! - (99 * 0.35) / ((22 + 16) * 16)) < 1e-12,
  );
  assert.ok(Math.abs(bek.summary.total! - (44 * 0.35) / 256) < 1e-12);
  assert.equal(
    bek.months.find((month) => month.month === "2026-11")?.total,
    history.histories[2].summary.total,
  );
  assert.equal(sysco.summary.total, history.histories[1].summary.total);
  assert.equal(bek.summary.assumptions.length, 0);
  assert.match(bek.summary.opsConfirmations[0], /Measured drained yield/);
  assert.equal(history.histories[0].summary.lines[0].unit, "lb");
  assert.ok(
    history.histories[0].summary.assumptions.some((s) =>
      s.startsWith("Assumption"),
    ),
  );
  assert.equal(
    history.histories.find((s) => s.storeId === "A")!.summary.assumptions
      .length,
    0,
    "exact Ops conversion is not relabeled as an assumption",
  );
});

test("chocolate milk carton counts are restricted to the matching product and physical pack", () => {
  const carton = {
    ...pickle,
    ingredientSourceId: "1075",
    sku: "2390942",
    pack: "24 x 8OZ",
  };
  const sourceMatch = approvedPurchaseConversion({
    ...carton,
    mappingStatus: "source_match",
  });
  assert.equal(sourceMatch?.costingPack, "24 x 1 EA");
  for (const patch of [
    { brandKey: "dunn_brothers" },
    { ingredientSourceId: "1042" },
    { supplier: "Other supplier" },
    { sku: "unreviewed" },
    { mappingStatus: "needs_review" },
    { pack: "18 x 8 OZ" },
    { pack: "24 x 12 OZ" },
    { costingPack: "24 x 1 EA" },
  ]) {
    assert.equal(approvedPurchaseConversion({ ...carton, ...patch }), null);
  }
});

test("Sysco classic blend tea costs by the 32 individual 2.75 oz bags in its case", () => {
  const tea = {
    ...pickle,
    ingredientSourceId: "1132",
    sku: "8525725",
    pack: "32 x 2.75OZ",
  };
  for (const pack of [tea.pack, "32 x 2.75 OZ"]) {
    const conversion = approvedPurchaseConversion({ ...tea, pack });
    assert.equal(conversion?.costingPack, "32 x 1 EA");
    assert.equal(conversion?.conversionApproval, "Count from supplier pack");
  }
  for (const change of [
    { pack: "32 x 2.75 FL OZ" },
    { pack: "32 x 3 OZ" },
    { pack: "16 x 2.75 OZ" },
    { brandKey: "dunn_brothers" },
    { ingredientSourceId: "1113" },
    { sku: "640558" },
    { supplier: "Other" },
    { mappingStatus: "needs_review" },
    { costingPack: "32 x 1 EA" },
  ])
    assert.equal(approvedPurchaseConversion({ ...tea, ...change }), null);
});

test("reviewed lemonade cartons use fluid ounces only for accepted listed SKUs and packs", () => {
  for (const [supplier, sku] of [
    ["Sysco", "7203978"],
    ["Ben E. Keith", "185673"],
    ["Shamrock Foods", "4952831"],
  ]) {
    const purchase = {
      ...pickle,
      ingredientSourceId: "1042",
      supplier,
      sku,
      pack: "12 x 32 OZ",
    };
    for (const purchaseGtin of [undefined, "different", "10860007779791"]) {
      const conversion = approvedPurchaseConversion({
        ...purchase,
        purchaseGtin,
      })!;
      assert.equal(conversion.costingPack, "12 x 32 FL OZ");
      const physical = physicalPurchasePack({
        ingredient_id: "1042",
        store_id: "A",
        month: "2026-11",
        pack: purchase.pack,
        spend: "96",
        cases: "1",
        costing_pack: conversion.costingPack,
        conversion_reason: conversion.conversionReason,
      });
      if (purchaseGtin === "10860007779791") {
        assert.deepEqual(physical, { quantity: 384, unit: "fl oz" });
        assert.equal(
          conversion.conversionApproval,
          "Volume from manufacturer pack",
        );
      } else {
        assert.deepEqual(physical, { quantity: 24, unit: "lb" });
        assert.match(conversion.conversionReason, /^Assumption/);
      }
    }
  }
  assert.equal(
    approvedPurchaseConversion({
      ...pickle,
      ingredientSourceId: "1042",
      sku: "7203978",
      purchaseGtin: "10860007779791",
      pack: "6 x 32 OZ",
    }),
    null,
  );
});

test("vanilla density is restricted to the approved SKU, GTIN and two 2.5-gallon bags", () => {
  const context = {
    ...pickle,
    ingredientSourceId: "1052",
    sku: "7087732",
    purchaseGtin: "10889356016654",
    pack: "2 x 2.5GAL",
  };
  const conversion = approvedPurchaseConversion(context)!;
  assert.ok(
    Math.abs(
      physicalPack(conversion.costingPack)!.quantity -
        Number("45.899724486106325"),
    ) < 1e-10,
  );
  assert.match(conversion.conversionReason, /1.10 kg\/L/);
  for (const patch of [
    { purchaseGtin: "different" },
    { purchaseGtin: undefined },
    { sku: "other" },
    { pack: "1 x 5 GAL" },
    { pack: "2 x 2 GAL" },
  ])
    assert.equal(approvedPurchaseConversion({ ...context, ...patch }), null);
});

test("the two reviewed jalapeno SKUs retain their distinct usable-weight estimates", () => {
  for (const [sku, ounces] of [
    ["8426330", "260"],
    ["6549511", "250"],
  ]) {
    const context = {
      ...pickle,
      ingredientSourceId: "1089",
      sku,
      pack: "4 x 1 GAL",
    };
    const converted = approvedPurchaseConversion(context)!;
    assert.equal(converted.costingPack, `1 x ${ounces} OZ`);
    assert.match(converted.conversionReason, /^Assumption/);
    assert.equal(
      approvedPurchaseConversion({ ...context, pack: "1 x 4 GAL" }),
      null,
    );
  }
});

test("only the two approved pack holds recover; invalid prices, credits and identity holds remain excluded", async () => {
  const { approvedPackRecovery, approvedPackRecoverySql } =
    await import("./approvedPurchaseConversions");
  const chicken = {
    ...pickle,
    ingredientSourceId: "1146",
    sku: "2390104",
    pack: "2 x 5#",
    purchaseDescription: "CHICKEN GROUND LEG MEAT FRZN",
    status: "pack_unverified",
    orderUom: "CS",
    spend: "67.04",
    cases: "2",
    reportedCasePrice: "33.52",
  };
  assert.equal(approvedPackRecovery(chicken)!.costingPack, "2 x 5 LB");
  const apple = {
    ...chicken,
    ingredientSourceId: "1001",
    sku: "5561626",
    pack: "72 x 3.9 OZ",
    purchaseGtin: "10014800211372",
    spend: "63.26",
    cases: "2",
    reportedCasePrice: "31.63",
  };
  assert.equal(approvedPackRecovery(apple)!.costingPack, "72 x 1 EA");
  for (const context of [chicken, apple]) {
    for (const patch of [
      { status: "credit" },
      { status: "identity_conflict" },
      { status: "pack_mismatch" },
      { status: "unmatched_product" },
      { orderUom: "EA" },
      { spend: "-67.04" },
      { spend: "0" },
      { cases: "0" },
      { reportedCasePrice: null },
      { reportedCasePrice: "1" },
      { mappingStatus: "source_match" },
      { sku: "other" },
    ])
      assert.equal(approvedPackRecovery({ ...context, ...patch }), null);
  }
  assert.equal(
    approvedPackRecovery({ ...apple, purchaseGtin: "different" }),
    null,
  );
  assert.equal(approvedPackRecovery({ ...apple, pack: "48 x 3.9 OZ" }), null);
  assert.equal(
    approvedPackRecovery({ ...chicken, purchaseDescription: "CHICKEN BREAST" }),
    null,
  );
  assert.equal(approvedPackRecovery({ ...chicken, pack: "2 x 4#" }), null);
  const sql = approvedPackRecoverySql();
  assert.match(sql, /o.status='pack_unverified'/);
  assert.match(sql, /imported\.parser_version NOT LIKE 'mooyah-incremental-%'/);
  assert.match(sql, /o.reported_case_price>0/);
  assert.match(
    sql,
    /abs\(o.spend\/NULLIF\(o.cases,0\)-o.reported_case_price\)<=0.011/,
  );
  assert.match(sql, /approved_link.mapping_status='accepted'/);
  assert.match(sql, /10014800211372/);
});

test("only the exact previously reviewed case identity recovers the jalapeno identity hold", async () => {
  const { approvedPackRecovery, approvedPackRecoverySql } =
    await import("./approvedPurchaseConversions");
  const context = {
    ...pickle,
    ingredientSourceId: "1089",
    sku: "8426330",
    pack: "4 x 1 GAL",
    purchaseGtin: "10734730039807",
    purchaseDcGtin: "10734730039807",
    purchaseDescription: "PEPPER JALAPENO SLICES",
    purchaseBrand: "CASA SOLANA CLASSIC (SYSCO)",
    purchaseManufacturer: "BAY VALLEY FOODS",
    purchaseManufacturerCode: "12730720211",
    status: "identity_conflict",
    orderUom: "CS",
    spend: "100",
    cases: "2",
    reportedCasePrice: "50",
  };
  const recovered = approvedPackRecovery(context)!;
  assert.equal(recovered.costingPack, "1 x 260 OZ");
  assert.match(recovered.conversionReason, /^Assumption/);
  for (const patch of [
    { brandKey: "dunn_brothers" },
    { ingredientSourceId: "other" },
    { sku: "6549511" },
    { purchaseGtin: "other" },
    { purchaseDcGtin: "00734730039800" },
    { purchaseDcGtin: "other" },
    { purchaseBrand: "OTHER BRAND" },
    { purchaseManufacturer: "OTHER" },
    { purchaseManufacturerCode: "other" },
    { purchaseDescription: "PEPPER JALAPENO WHOLE" },
    { pack: "1 x 4 GAL" },
    { status: "credit" },
    { status: "pack_mismatch" },
    { status: "unsupported_billing_unit" },
    { orderUom: "EA" },
    { spend: "-100" },
    { reportedCasePrice: "49" },
    { mappingStatus: "source_match" },
  ])
    assert.equal(
      approvedPackRecovery({ ...context, ...patch }),
      null,
      JSON.stringify(patch),
    );
  const sql = approvedPackRecoverySql();
  assert.match(sql, /o.brand_key='mooyah'/);
  assert.match(sql, /o.status='identity_conflict'/);
  assert.match(sql, /o.raw_data->>'DC Product UPC'='10734730039807'/);
  assert.doesNotMatch(sql, /00734730039800/);
  assert.match(sql, /12730720211/);
});
