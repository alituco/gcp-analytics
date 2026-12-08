import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  FlagSource,
  FlagWorkbookLine,
  RecipeFlag,
} from "./recipeFlagsApi";

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = (module) => {
  module.exports = {};
};
const { RecipeFlagDetail } =
  require("./RecipeFlagDetail") as typeof import("./RecipeFlagDetail");
const { ServingGroupReview } =
  require("./ServingGroupReview") as typeof import("./ServingGroupReview");
if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
else delete require.extensions[".css"];

const menu = {
  id: "menu-id",
  kind: "menu",
  sourceId: "147",
  name: "Big Moo Shake",
  workbookId: "menu-id",
  workbookSourceId: "147",
  workbookName: "Big Moo Shake",
} as const satisfies FlagSource;
const prep = {
  id: "prep-id",
  kind: "prep",
  sourceId: "2040",
  name: "BIG MOO SHAKE",
  workbookId: "prep-id",
  workbookSourceId: "2040",
  workbookName: "BIG MOO SHAKE",
} as const satisfies FlagSource;
const headings = [
  "Master ID",
  "Master Item Type",
  "Master Item Name",
  "Child ID",
  "Child Item Name",
  "Quantity",
  "Recipe Unit",
  "Item Type",
];
const row = (
  values: (string | null)[],
  rowNumber: string,
): FlagWorkbookLine => ({
  file: "Original.xlsx",
  sheet: "in",
  row: rowNumber,
  quantity: values[5],
  unit: values[6],
  cells: headings.map((column, i) => ({ column, value: values[i] })),
});
const flag: RecipeFlag = {
  id: "portion",
  kind: "portion",
  status: "estimate",
  recipeId: menu.id,
  recipeName: menu.name,
  recipeSource: menu,
  targetName: prep.name,
  targetSource: prep,
  componentId: "line",
  position: 1,
  workbookAmount: "1 20 OZ SHAKE",
  currentAmount: "1 fl oz",
  estimate: "1 full prep",
  estimateBasis: "Assumes one batch.",
  question: "How much of the BIG MOO SHAKE prep goes into one Big Moo Shake?",
  relatedRecipes: [],
  ingredientId: null,
  subRecipeId: prep.id,
  allowedUnits: ["oz", "fl oz"],
  expectedRevision: "v1",
  productId: null,
  productName: null,
  purchaseUnit: null,
  workbookYield: null,
  workbookLine: row(
    [
      "147",
      "MENUITEM",
      "Big Moo Shake",
      "2040",
      "BIG MOO SHAKE",
      "1",
      "20 OZ SHAKE",
      "PREP",
    ],
    "466",
  ),
  prepInputs: [
    {
      ...row(
        [
          "2040",
          "PREP",
          "BIG MOO SHAKE",
          "1052",
          "Ice Cream Mix Sftsr Van 10%",
          "10",
          "oz",
          "INGR",
        ],
        "89",
      ),
      id: "mix-id",
      kind: "ingredient",
      name: "Ice Cream Mix Sftsr Van 10%",
      sourceId: "1052",
    },
  ],
};
const render = (data: RecipeFlag, canReview = false) =>
  renderToStaticMarkup(
    React.createElement(RecipeFlagDetail, {
      flag: data,
      canReview,
      date: "2026-11-30",
      onSaved() {},
      onRefresh() {},
    }),
  );

test("a purchase-unit mismatch asks the same ingredient question for both roles and accepts only the fixed unit", () => {
  const mix = flag.prepInputs[0];
  const question = `How many fl oz of ${mix.name} go into ${menu.name}?`;
  const mismatch: RecipeFlag = {
    ...flag,
    question,
    allowedUnits: ["fl oz"],
    purchasePortion: {
      ingredientId: mix.id!,
      ingredientName: mix.name,
      unit: "fl oz",
      workbookAmount: "10 oz",
    },
  };
  for (const canReview of [true, false]) {
    const html = render(mismatch, canReview);
    assert.ok(html.includes(question));
    assert.ok(html.includes(`The workbook lists 10 oz of ${mix.name}.`));
    assert.match(html, /Supplier pricing is per fl oz/);
    assert.match(html, /View full workbook recipe/);
    assert.doesNotMatch(
      html,
      /<select|<table|empty container|flavor additions/i,
    );
    assert.equal(
      (html.match(/type="number"/g) ?? []).length,
      canReview ? 1 : 0,
    );
    if (canReview) {
      assert.match(html, /type="number"[^>]*value=""/);
      assert.match(html, /<span>fl oz<\/span>/);
      assert.match(html, /<button[^>]* disabled=""[^>]*>Save<\/button>/);
    } else assert.doesNotMatch(html, /type="submit"/);
  }
});

test("an individual pan review asks for the food in the workbook portion and keeps source rows below it", () => {
  const review: RecipeFlag = {
    ...flag,
    recipeName: "Burger",
    targetName: "SAUTEED MUSHROOMS",
    workbookAmount: "1 1/6 PAN",
    currentAmount: "1 1/6 PAN",
    workbookLine: row(
      [
        "51",
        "MENUITEM",
        "Burger",
        "29",
        "SAUTEED MUSHROOMS",
        "1",
        "1/6 PAN",
        "PREP",
      ],
      "71",
    ),
    allowedUnits: ["oz"],
  };
  for (const canReview of [true, false]) {
    const html = render(review, canReview);
    const question =
      "The workbook lists 1 × “1/6 PAN”. How many oz of SAUTEED MUSHROOMS go into Burger?";
    assert.ok(html.includes(question));
    assert.ok(html.indexOf(question) < html.indexOf("Original workbook row"));
    assert.doesNotMatch(html, /Use a measuring cup|Zero the scale/);
  }
  const edited = render({ ...review, currentAmount: "2 fl oz" }, true);
  assert.ok(edited.includes(review.question));
  assert.doesNotMatch(edited, /The workbook lists 1 ×/);
});

test("portion flags preserve the original eight columns, amounts, labels and links in separate parent and prep rows", () => {
  const html = render(flag);
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/g)].map(
    (m) => m[1],
  );
  assert.equal(tables.length, 2);
  for (const table of tables)
    assert.deepEqual(
      [...table.matchAll(/<th scope="col">(.*?)<\/th>/g)].map((m) => m[1]),
      headings,
    );
  assert.match(tables[0], /recipeId=menu-id[^>]*>Big Moo Shake</);
  assert.match(tables[0], /recipeId=prep-id[^>]*>BIG MOO SHAKE</);
  assert.match(tables[0], /<td>1<\/td><td>20 OZ SHAKE<\/td>/);
  assert.match(
    tables[1],
    /ingredientId=mix-id[^>]*>Ice Cream Mix Sftsr Van 10%</,
  );
  assert.match(tables[1], /<td>10<\/td><td>oz<\/td>/);
  assert.doesNotMatch(html, /Original\.xlsx|Sheet “in”|Row (466|89)\b/);
  assert.match(
    html,
    /<details[^>]*><summary>Prep recipe rows \(1\)<\/summary>/,
  );
  assert.ok(html.includes(flag.question));
  assert.doesNotMatch(html, /Current estimate|1 full prep/);
  assert.doesNotMatch(html, /Save measurement|Assumes one batch|1 fl oz/);
  const admin = render(flag, true);
  assert.ok(admin.includes(flag.question));
  assert.doesNotMatch(admin, /Use a measuring cup/);
  assert.match(admin, /Save portion/);
  assert.doesNotMatch(
    render(
      {
        ...flag,
        recipeSource: prep,
        recipeName: "SWEET TEA",
        allowedUnits: ["fl oz"],
      },
      true,
    ),
    /Amount per batch of SWEET TEA/,
  );
});

test("absent source rows are not reconstructed from editable or costing values; blanks stay blank", () => {
  const html = render({
    ...flag,
    workbookLine: { ...flag.workbookLine!, cells: null },
    prepInputs: [],
  });
  assert.doesNotMatch(html, /<table|20 OZ SHAKE|1 fl oz/);
  assert.match(html, /Original workbook row unavailable/);
  const partial = render({
    ...flag,
    workbookLine: row(
      [
        "147",
        "MENUITEM",
        "Big Moo Shake",
        "2040",
        "BIG MOO SHAKE",
        "",
        null,
        "PREP",
      ],
      "466",
    ),
    prepInputs: [],
  });
  assert.match(partial, /<td aria-label="Blank workbook cell"><\/td>/);
  assert.match(partial, />Unavailable<\/span>/);
});

test("prep inputs from one worksheet share their header while keeping their individual source row and displayed quantity", () => {
  const first = flag.prepInputs[0];
  const extra = {
    ...first,
    row: "90",
    cells: first.cells!.map((cell) =>
      cell.column === "Quantity"
        ? { ...cell, value: "35.270000000000003", displayValue: "35.27" }
        : cell,
    ),
  };
  const html = render({ ...flag, prepInputs: [first, extra] });
  assert.equal((html.match(/<table\b/g) ?? []).length, 2);
  assert.equal((html.match(/<th scope="col">Quantity<\/th>/g) ?? []).length, 2);
  assert.match(html, /scope="row">89<\/th>/);
  assert.match(html, /scope="row">90<\/th>/);
  assert.match(html, /<td title="35\.270000000000003">35\.27<\/td>/);
  const sheets = render({
    ...flag,
    prepInputs: [first, { ...extra, sheet: "other" }],
  });
  assert.equal((sheets.match(/<table\b/g) ?? []).length, 3);
});

test("prep yield and product reviews label their measurement and show admin controls", () => {
  const yieldFlag: RecipeFlag = {
    ...flag,
    kind: "prep_yield",
    recipeId: prep.id,
    recipeName: prep.name,
    recipeSource: prep,
    workbookLine: null,
    question: "What does one batch yield?",
  };
  assert.doesNotMatch(
    render(flag, true),
    /Recipe as of|Effective Nov 30, 2026/,
  );
  const yieldHtml = render(yieldFlag, true);
  assert.match(yieldHtml, /<details[^>]*open=""/);
  assert.ok(yieldHtml.includes(yieldFlag.question));
  assert.match(yieldHtml, /Batch yield/);
  assert.match(
    yieldHtml,
    /This yield applies to every date that uses the same batch recipe/,
  );
  assert.doesNotMatch(yieldHtml, /Recipe as of|Effective Nov 30, 2026/);
  const prod: RecipeFlag = {
    ...flag,
    kind: "product_measurement",
    question: "How much does one US fl oz weigh?",
    productId: "sauce-id",
    productName: "Sauce",
    purchaseUnit: "fl_oz",
    prepInputs: [],
  };
  assert.match(render(prod, true), /Weight per US fl oz/);
  assert.match(render(prod, true), /Effective Nov 30, 2026/);
  assert.ok(render(prod, true).includes(prod.question));
  assert.match(
    render({ ...prod, purchaseUnit: "each" }, true),
    /Weight per item/,
  );
  const drained = render(
    {
      ...prod,
      productPack: { label: "5-gallon container", quantityFlOz: 640 },
    },
    true,
  );
  assert.match(drained, /Drained weight per 5-gallon container/);
  assert.doesNotMatch(drained, /Weight per US fl oz/);
  assert.doesNotMatch(render(prod), /Save measurement/);
});

test("one ingredient measurement shows the different workbook quantities it will apply to", () => {
  const members = [
    {
      flagId: "portion:burger:one",
      recipeId: "burger",
      recipeName: "Avocado Ranch Burger",
      sourceQuantity: 0.25,
      workbookAmount: "0.25 ea",
    },
    {
      flagId: "portion:catering:two",
      recipeId: "catering",
      recipeName: "Catering Avocado",
      sourceQuantity: 1.25,
      workbookAmount: "1.25 ea",
    },
    {
      flagId: "portion:prep:three",
      recipeId: "prep",
      recipeName: "AVOCADO - SLICED",
      sourceQuantity: 2,
      workbookAmount: "2 ea",
    },
  ];
  const grouped: RecipeFlag = {
    ...flag,
    id: "shared-avocado",
    targetName: "Avocado Hass Ripe Fresh #2",
    allowedUnits: ["oz"],
    question: "How many oz does one Avocado Hass Ripe Fresh #2 weigh?",
    purchasePortion: {
      ingredientId: "avocado",
      ingredientName: "Avocado Hass Ripe Fresh #2",
      unit: "oz",
      workbookAmount: null,
    },
    portionGroup: { sourceUnit: "ea", members },
  };
  for (const canReview of [false, true]) {
    const html = render(grouped, canReview);
    assert.ok(
      html.includes(
        "How many oz does 0.25 ea of Avocado Hass Ripe Fresh #2 weigh as purchased?",
      ),
    );
    assert.match(html, /Applies to 3 recipes/);
    assert.match(html, /Workbook quantities · 3 recipes/);
    for (const member of members) {
      assert.ok(html.includes(member.workbookAmount));
      assert.ok(html.includes(member.recipeName));
    }
    assert.equal(
      (html.match(/type="number"/g) ?? []).length,
      canReview ? 1 : 0,
    );
    assert.equal(html.includes("Save for 3 recipes"), canReview);
    assert.doesNotMatch(html, /Checking affected recipes/);
  }
});

test("an earlier serving prefills the editable workbook measurement and requires an explicit group save", () => {
  const ingredientName = "Vanilla Ice Cream Mix";
  const group: RecipeFlag = {
    ...flag,
    status: "missing",
    estimate: null,
    question: `For ${ingredientName}, how many fl oz are in 1 oz?`,
    allowedUnits: ["fl oz"],
    purchasePortion: {
      ingredientId: "mix",
      ingredientName,
      unit: "fl oz",
      workbookAmount: null,
    },
    portionGroup: {
      sourceUnit: "oz",
      suggestedMeasurement: {
        recipeName: "Big Moo Shake",
        sourceQuantity: 10,
        purchaseQuantity: 8,
        quantityPerUnit: 0.8,
      },
      members: [
        { recipeId: "big", recipeName: "Big Shake", sourceQuantity: 10 },
        { recipeId: "little", recipeName: "Little Shake", sourceQuantity: 5 },
      ].map((m) => ({
        ...m,
        flagId: m.recipeId + ":mix",
        workbookAmount: `${m.sourceQuantity} oz`,
      })),
    },
  };
  for (const canReview of [false, true]) {
    const html = render(group, canReview);
    assert.ok(html.includes("Big Moo Shake uses 8 fl oz."));
    assert.ok(html.includes("The corresponding workbook amount is 10 oz."));
    assert.ok(
      html.includes(
        "Use the measurement from Big Moo Shake for the other Vanilla Ice Cream Mix recipes?",
      ),
    );
    assert.doesNotMatch(
      html,
      /Yes, apply|Enter a different measurement|Was that for/,
    );
    assert.ok(!html.includes(group.question));
    assert.equal(html.includes('type="submit"'), canReview);
    assert.equal(
      (html.match(/type="number"/g) ?? []).length,
      canReview ? 1 : 0,
    );
    if (canReview) {
      assert.match(html, /type="number"[^>]*value="8"/);
      assert.match(
        html,
        /<button[^>]*type="submit"[^>]*>Save for 2 recipes<\/button>/,
      );
    }
  }
});

test("a nested group shows the parent serving alongside the ingredient amount in its prep", () => {
  const nested: RecipeFlag = {
    ...flag,
    status: "missing",
    estimate: null,
    allowedUnits: ["fl oz"],
    purchasePortion: {
      ingredientId: "mix",
      ingredientName: "Vanilla Mix",
      unit: "fl oz",
      workbookAmount: null,
    },
    portionGroup: {
      sourceUnit: "oz",
      members: [
        {
          flagId: "portion:big:base",
          recipeId: "big",
          recipeName: "Big Moo Shake",
          workbookAmount: "1 20 OZ SHAKE",
          sourceQuantity: 10,
          viaPrep: {
            id: "prep",
            name: "BIG MOO SHAKE",
            workbookAmount: "10 oz",
          },
        },
        {
          flagId: "portion:prep:mix",
          recipeId: "prep",
          recipeName: "BIG MOO SHAKE",
          workbookAmount: "10 oz",
          sourceQuantity: 10,
        },
      ],
    },
  };
  for (const canReview of [true, false]) {
    const html = render(nested, canReview);
    assert.ok(
      html.includes("How many fl oz does 10 oz of Vanilla Mix measure?"),
    );
    assert.ok(html.includes("1 20 OZ SHAKE"));
    assert.ok(html.includes("10 oz in BIG MOO SHAKE"));
    assert.ok(html.includes("Applies to 2 recipes"));
    assert.equal(html.includes("Save for 2 recipes"), canReview);
  }
});

test("a shared prep shows each recipe's workbook amount and only offers supported measurements to reviewers", () => {
  const group: RecipeFlag = {
    ...flag,
    id: "prep_batch:campfire",
    targetName: "Campfire Sauce",
    subRecipeId: "campfire",
    question:
      "How many fl oz of Campfire Sauce does 1 workbook Batch represent?",
    allowedUnits: ["fl oz"],
    portionGroup: {
      sourceUnit: "Batch",
      members: [
        {
          flagId: "portion:sauce:first",
          recipeId: "sauce",
          recipeName: "Campfire Sauce",
          sourceQuantity: 2,
          workbookAmount: "2 Batch",
        },
        {
          flagId: "portion:burger:second",
          recipeId: "burger",
          recipeName: "Bacon Cheeseburger",
          sourceQuantity: 1,
          workbookAmount: "1 Batch",
        },
      ],
    },
  };
  for (const canReview of [true, false]) {
    const html = render(group, canReview);
    assert.ok(
      html.includes(
        "How many fl oz of prepared Campfire Sauce go into one Bacon Cheeseburger?",
      ),
    );
    assert.ok(!html.includes(group.question));
    for (const member of group.portionGroup!.members) {
      assert.ok(
        html.includes(`View full workbook recipe for ${member.recipeName}`),
      );
      assert.ok(html.includes(member.workbookAmount));
    }
    assert.match(html, /Workbook quantities · 2 recipes/);
    assert.doesNotMatch(
      html,
      /One full prep batch|type="radio"|Checking affected recipes/,
    );
    if (canReview) {
      assert.match(html, /Total for one Bacon Cheeseburger/);
      assert.match(html, /type="number"[^>]*value=""/);
      assert.match(html, />fl oz</);
      assert.doesNotMatch(html, /<select/);
      assert.match(html, /<button[^>]* disabled=""[^>]*>Save for 2 recipes/);
    } else assert.doesNotMatch(html, /type="number"|type="submit"/);
  }
  const tea: RecipeFlag = {
    ...group,
    targetName: "UNSWEET TEA",
    portionGroup: {
      sourceUnit: "Batch",
      members: [
        {
          flagId: "iced",
          recipeId: "iced",
          recipeName: "Fountain Iced Tea",
          sourceQuantity: 30,
          workbookAmount: "30 BATCH",
        },
        {
          flagId: "gallon",
          recipeId: "gallon",
          recipeName: "Catering Unsweet Tea Gallon",
          sourceQuantity: 128,
          workbookAmount: "128 BATCH",
        },
      ],
    },
  };
  for (const canReview of [true, false]) {
    const html = render(tea, canReview);
    assert.match(
      html,
      /How many fl oz of prepared UNSWEET TEA go into one Catering Unsweet Tea Gallon\?/,
    );
    assert.doesNotMatch(html, /1 workbook Batch|<select/);
    if (canReview)
      assert.match(html, /Total for one Catering Unsweet Tea Gallon/);
  }
  const mixed = render({ ...group, allowedUnits: ["oz", "fl oz"] }, true);
  assert.match(mixed, /<option value=""[^>]*selected=""/);
  assert.match(mixed, /<option value="oz"/);
  assert.match(mixed, /<option value="fl oz"/);
  assert.doesNotMatch(mixed, /<option value="batch"/);
});

test("shared portion reviews expose an inline ingredient toggle for every recipe and limit editing to reviewers", () => {
  const one: RecipeFlag = {
    ...flag,
    targetName: "FRIED ONION STRINGS",
    workbookLine: row(
      [
        "51",
        "MENUITEM",
        "Burger",
        "2046",
        "FRIED ONION STRINGS",
        "1",
        "1/3 PAN",
        "PREP",
      ],
      "429",
    ),
    estimate: "1 oz",
    allowedUnits: ["oz"],
  };
  const two = {
    ...one,
    id: "another-line",
    recipeId: "second",
    recipeName: "Combo",
  };
  const members = [one, two];
  const group = {
    id: "g",
    memberIds: members.map((m) => m.id),
    needsYieldFor: ["oz" as const],
    expectedRevision: "both-v1",
  };
  for (const canReview of [false, true]) {
    const html = renderToStaticMarkup(
      React.createElement(ServingGroupReview, {
        question: { type: "shared", id: group.id, group, members },
        date: "2026-12-01",
        canReview,
        yieldLink: React.createElement(
          "a",
          { href: "/flags?flagId=prep_yield:prep-id" },
          "Record finished batch weight",
        ),
        onSaved() {},
        onRefresh() {},
      }),
    );
    assert.ok(html.includes(one.recipeName));
    assert.ok(html.includes(two.recipeName));
    assert.ok(
      html.includes(
        `The workbook lists 1 × “1/3 PAN”. How many oz of ${one.targetName} go into one menu item?`,
      ),
    );
    assert.equal(html.includes("Weight of this portion (oz)"), canReview);
    assert.ok(
      html.includes(
        canReview ? "Apply to recipes · 2 of 2 selected" : "Recipes (2)",
      ),
    );
    assert.doesNotMatch(html, /<details[^>]* open/);
    assert.doesNotMatch(html, /\bserving\b/i);
    for (const m of members)
      assert.ok(html.includes("Show ingredients for " + m.recipeName));
    assert.doesNotMatch(
      html,
      /Why this is an estimate|Assumes one batch|Loading workbook recipe/,
    );
    assert.doesNotMatch(html, /Estimated portion per item|value="1"/);
    assert.equal(/type="submit"[^>]*disabled/.test(html), canReview);
    assert.match(html, /Record finished batch weight/);
    assert.equal(html.includes('type="checkbox"'), canReview);
  }
});

test("missing sauce portions ask for the workbook quantity in the required unit and omit batch percentages", () => {
  const sauce: RecipeFlag = {
    ...flag,
    id: "portion:sauce",
    targetName: "CREAMY MUSTARD",
    allowedUnits: ["fl oz"],
    recipeName: "Mushroom Swiss Burger",
    workbookAmount: "1 SCOOP",
    currentAmount: "1 SCOOP",
    workbookLine: row(
      [
        "1",
        "MENUITEM",
        "Mushroom Swiss Burger",
        "2",
        "CREAMY MUSTARD",
        "1",
        "SCOOP",
        "PREP",
      ],
      "9",
    ),
    estimate: "5.222% of a prep batch",
  };
  const members = [sauce, { ...sauce, id: "portion:combo", recipeId: "combo" }];
  const group = {
    id: "sauce-group",
    memberIds: members.map((m) => m.id),
    expectedRevision: "s1",
    needsYieldFor: [],
  };
  for (const canReview of [true, false]) {
    const individual = render(sauce, canReview);
    const shared = renderToStaticMarkup(
      React.createElement(ServingGroupReview, {
        question: { type: "shared", id: group.id, group, members },
        date: "2026-12-02",
        canReview,
        onSaved() {},
        onRefresh() {},
      }),
    );
    for (const html of [individual, shared]) {
      assert.match(html, /How many fl oz of CREAMY MUSTARD/);
      assert.doesNotMatch(html, /5.222%|Estimated portion|Current estimate/);
    }
  }
});

test("a workbook label can be confirmed or measured once by an admin", () => {
  const data: RecipeFlag = {
    ...flag,
    question: "Does “oz” mean fl oz for Drink Lemonade Conc?",
    allowedUnits: ["fl oz"],
    targetName: "Drink Lemonade Conc",
    portionGroup: {
      sourceUnit: "oz",
      mode: "workbook_unit",
      members: [
        {
          flagId: "example",
          recipeId: menu.id,
          recipeName: "Fountain Lemonade",
          workbookAmount: "1.88 oz",
          sourceQuantity: 1.88,
        },
      ],
    },
  };
  const html = render(data, true);
  assert.match(html, /Yes, confirm fl oz/);
  assert.match(html, /Enter a measured amount/);
  assert.match(html, /1.88 oz/);
  assert.doesNotMatch(html, /1.88 fl oz/);
  const viewer = render(data, false);
  assert.doesNotMatch(viewer, /Enter a measured amount|Yes, confirm/);
});

test("one workbook-unit question accepts a blank measured value and preserves different quantities per recipe", () => {
  const members = ["2", "1"].map(
    (qty, i): RecipeFlag => ({
      ...flag,
      id: "portion-" + i,
      recipeId: "menu-" + i,
      recipeName: ["Onion burger", "Combo"][i],
      targetName: "GRILLED ONION",
      allowedUnits: ["oz"],
      estimate: i ? "1 oz" : "2 oz",
      workbookLine: row(
        [
          "12",
          "MENUITEM",
          "Burger",
          "29",
          "GRILLED ONION",
          qty,
          "1/6 PAN",
          "PREP",
        ],
        "7" + i,
      ),
    }),
  );
  const group = {
    id: "group",
    perWorkbookUnit: "1/6 PAN",
    expectedRevision: "v1",
    needsYieldFor: [],
    memberIds: members.map((m) => m.id),
  };
  for (const canReview of [true, false]) {
    const html = renderToStaticMarkup(
      React.createElement(ServingGroupReview, {
        question: { type: "shared", id: group.id, members, group },
        date: "2026-12-02",
        canReview,
        onSaved() {},
        onRefresh() {},
      }),
    );
    assert.ok(
      html.includes(
        "When the workbook lists 1 × “1/6 PAN”, how many oz of GRILLED ONION does that mean?",
      ),
    );
    assert.ok(html.includes("2 × “1/6 PAN”"));
    assert.ok(
      html.includes(
        "Each selected recipe uses this amount multiplied by its workbook quantity.",
      ),
    );
    assert.doesNotMatch(html, /Estimated portion|<details[^>]*open|<select/);
    assert.equal(/type="number"[^>]*value=""/.test(html), canReview);
    assert.equal(/<button type="submit"[^>]*disabled=""/.test(html), canReview);
  }
});
