import { runWithAccessExecution } from "../accessV2/runtime";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnLtoDailyFrequencySql,
  dunnLtoExportTestUtils,
  validateDunnLtoExportDefinition,
  type DunnLtoExportDefinition,
  type DunnLtoExportMapping,
} from "./dunnLtoExport.service";

type ItemPair = readonly [itemId: string, buttonName: string];
type ItemMapping = readonly [
  itemId: string,
  buttonName: string,
  itemName: string,
];

const SUMMER_MAPPINGS: readonly DunnLtoExportMapping[] = [
  {
    itemId: "6714",
    buttonName: "SButterflyCitrusSpritz",
    itemName: "S Refresher Shaken Butterfly Citrus Spritz",
  },
  {
    itemId: "6715",
    buttonName: "MButterflyCitrusSpritz",
    itemName: "M Refresher Shaken Butterfly Citrus Spritz",
  },
  {
    itemId: "6713",
    buttonName: "LButterflyCitrusSpritz",
    itemName: "L Refresher Shaken Butterfly Citrus Spritz",
  },
  {
    itemId: "6716",
    buttonName: "XLButterflyCitrusSpritz",
    itemName: "XL Refresher Shaken Butterfly Citrus Spritz",
  },
  {
    itemId: "6720",
    buttonName: "SButterscotchBarrelFizz",
    itemName: "S Dirty Butterscotch Barrel Fizz",
  },
  {
    itemId: "6721",
    buttonName: "MButterscotchBarrelFizz",
    itemName: "M Dirty Butterscotch Barrel Fizz",
  },
  {
    itemId: "6719",
    buttonName: "LButterscotchBarrelFizz",
    itemName: "L Dirty Butterscotch Barrel Fizz",
  },
  {
    itemId: "6722",
    buttonName: "XLButterscotchBarrelFizz",
    itemName: "XL Dirty Butterscotch Barrel Fizz",
  },
  {
    itemId: "6708",
    buttonName: "SEspressotini",
    itemName: "S Shaken Espresso Espressotini",
  },
  {
    itemId: "6709",
    buttonName: "MEspressotini",
    itemName: "M Shaken Espresso Espressotini",
  },
  {
    itemId: "6707",
    buttonName: "LEspressotini",
    itemName: "L Shaken Espresso Espressotini",
  },
  {
    itemId: "6710",
    buttonName: "XLEspressotini",
    itemName: "XL Shaken Espresso Espressotini",
  },
  {
    itemId: "6723",
    buttonName: "NewYorkSwirl",
    itemName: "Coffee Cake New York Swirl",
  },
  {
    itemId: "3952",
    buttonName: "CinnamonTwist",
    itemName: "Cinnamon Twist",
  },
];

const FALL_MAPPINGS: readonly DunnLtoExportMapping[] = [
  {
    itemId: "6771",
    buttonName: "MDirtySodaCaramelApple",
    itemName: "M Dirty Soda Caramel Apple",
  },
  {
    itemId: "6770",
    buttonName: "LDirtySodaCaramelApple",
    itemName: "L Dirty Soda Caramel Apple",
  },
  {
    itemId: "6773",
    buttonName: "XLDirtySodaCaramelApple",
    itemName: "XL Dirty Soda Caramel Apple",
  },
  {
    itemId: "5183",
    buttonName: "SPumpkinPieLatte",
    itemName: "S Latte Pumpkin Pie",
  },
  {
    itemId: "5184",
    buttonName: "MPumpkinPieLatte",
    itemName: "M Latte Pumpkin Pie",
  },
  {
    itemId: "5182",
    buttonName: "LPumpkinPieLatte",
    itemName: "L Latte Pumpkin Pie",
  },
  {
    itemId: "5185",
    buttonName: "XLPumpkinPieLatte",
    itemName: "XL Latte Pumpkin Pie",
  },
  {
    itemId: "3932",
    buttonName: "PumpkinMuffin",
    itemName: "Muffin Pumpkin",
  },
  {
    itemId: "5668",
    buttonName: "SPumpkinPieNirvana",
    itemName: "S Nirvana Pumpkin Pie",
  },
  {
    itemId: "5667",
    buttonName: "LPumpkinPieNirvana",
    itemName: "L Nirvana Pumpkin Pie",
  },
  {
    itemId: "5669",
    buttonName: "XLPumpkinPieNirvana",
    itemName: "XL Nirvana Pumpkin Pie",
  },
  {
    itemId: "5196",
    buttonName: "MPumpkinPieNitroNirvana",
    itemName: "M Nitro Nirvana Pumpkin Pie",
  },
  {
    itemId: "5250",
    buttonName: "SBrownButterPumpkinShakenColdBrew",
    itemName: "S Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5250",
    buttonName: "SBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    itemName: "S Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5251",
    buttonName: "MBrownButterPumpkinShakenColdBrew",
    itemName: "M Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5251",
    buttonName: "MBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    itemName: "M Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5249",
    buttonName: "LBrownButterPumpkinShakenColdBrew",
    itemName: "L Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5249",
    buttonName: "LBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    itemName: "L Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "5252",
    buttonName: "XLBrownButterPumpkinShakenColdBrew",
    itemName: "XL Shaken Brown Butter Pumpkin Cold Brew",
  },
  {
    itemId: "6775",
    buttonName: "ChickenWaffleSandwich",
    itemName: "Waffle, Cheddar, Egg, Chicken Sausage Sandwich",
  },
  {
    itemId: "6775",
    buttonName: "ChickenSausageSandwich",
    itemName: "Waffle, Cheddar, Egg, Chicken Sausage Sandwich",
  },
  {
    itemId: "6822",
    buttonName: "1#ElSalvador2026",
    itemName: "1# Beans El Salvador",
  },
  {
    itemId: "6818",
    buttonName: "1/2#ElSalvador2026",
    itemName: "1/2# Beans El Salvador",
  },
  {
    itemId: "6819",
    buttonName: "1/4#ElSalvador2026",
    itemName: "1/4# Beans El Salvador",
  },
];

const SUMMER_DEFINITION: DunnLtoExportDefinition = {
  campaignKey: "summer_2026",
  revisionId: 1,
  filenamePrefix: "Dunn_Brothers_LTO_Daily_Frequency",
  effectiveStartDate: "2026-06-01",
  effectiveEndDate: "2026-07-31",
  mappings: SUMMER_MAPPINGS,
};

const FALL_DEFINITION: DunnLtoExportDefinition = {
  campaignKey: "fall_2026",
  revisionId: 2,
  filenamePrefix: "Dunn_Brothers_Fall_2026_LTO_Daily_Frequency",
  effectiveStartDate: "2026-08-01",
  effectiveEndDate: null,
  mappings: FALL_MAPPINGS,
};

function definition(
  overrides: Partial<DunnLtoExportDefinition> = {},
): DunnLtoExportDefinition {
  return {
    campaignKey: "test_2026",
    revisionId: 9,
    filenamePrefix: "Dunn_Test_LTO",
    effectiveStartDate: "2026-08-01",
    effectiveEndDate: "2026-09-30",
    mappings: [
      {
        itemId: "100",
        buttonName: "TestButton",
        itemName: "Test Item",
      },
    ],
    ...overrides,
  };
}

function sqlFor(
  exportDefinition: DunnLtoExportDefinition,
  startDate = exportDefinition.effectiveStartDate,
  endDate = exportDefinition.effectiveEndDate ?? "2026-12-31",
): string {
  return buildDunnLtoDailyFrequencySql({
    storeScope: "all",
    definition: exportDefinition,
    startDate,
    endDate,
  });
}

function sortedPairKeys(pairs: readonly ItemPair[]): string[] {
  return pairs.map(([itemId, buttonName]) => `${itemId}\0${buttonName}`).sort();
}

function expectedPairKeys(mappings: readonly DunnLtoExportMapping[]): string[] {
  return sortedPairKeys(
    mappings.map(({ itemId, buttonName }) => [itemId, buttonName]),
  );
}

function extractItemMappings(sql: string): ItemMapping[] {
  return Array.from(
    sql.matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/g),
    (match) => [match[1], match[2], match[3]] as const,
  );
}

test("normalizes Dunn store IDs and retains exact item ID/button-name matching", () => {
  const sql = sqlFor(SUMMER_DEFINITION, "2026-06-01", "2026-06-30");

  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /WHEN trim\(p\.site_id\) = '1601' THEN '160'/,
  );
  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /regexp_like\(lower\(trim\(p\.site_id\)\), '\^new\[0-9\]\+\$'\)/,
  );
  assert.match(sql, /AS canonical_store_id/);
  assert.match(sql, /CAST\(p\.item_id AS varchar\) = m\.item_id/);
  assert.match(sql, /p\.button_name = m\.button_name/);
  assert.doesNotMatch(sql, /lower\(p\.button_name\)|LIKE m\.button_name/i);
  assert.match(
    sql,
    /GROUP BY\s+p\.busi_date,\s+p\.canonical_store_id,\s+m\.item_id,\s+m\.item_name/,
  );
});

test("accepts DB-supplied Summer and Fall fixtures without mixing mappings", () => {
  const summerMappings = extractItemMappings(
    sqlFor(SUMMER_DEFINITION, "2026-06-01", "2026-06-30"),
  );
  const fallMappings = extractItemMappings(
    sqlFor(FALL_DEFINITION, "2026-08-01", "2026-08-31"),
  );
  const summerPairs = summerMappings.map(
    ([itemId, buttonName]) => [itemId, buttonName] as const,
  );
  const fallPairs = fallMappings.map(
    ([itemId, buttonName]) => [itemId, buttonName] as const,
  );

  assert.equal(summerPairs.length, 14);
  assert.equal(fallPairs.length, 24);
  assert.deepEqual(
    sortedPairKeys(summerPairs),
    expectedPairKeys(SUMMER_MAPPINGS),
  );
  assert.deepEqual(sortedPairKeys(fallPairs), expectedPairKeys(FALL_MAPPINGS));
  const summerPairKeys = new Set(sortedPairKeys(summerPairs));
  assert.deepEqual(
    sortedPairKeys(fallPairs).filter((pair) => summerPairKeys.has(pair)),
    [],
  );
});

test("rolls exact aliases up by shared item ID and item name", () => {
  const mappings = extractItemMappings(
    sqlFor(FALL_DEFINITION, "2026-08-01", "2026-08-31"),
  ).filter(([itemId]) => itemId === "5250");

  assert.equal(mappings.length, 2);
  assert.equal(new Set(mappings.map(([, , itemName]) => itemName)).size, 1);
  assert.equal(new Set(mappings.map(([, buttonName]) => buttonName)).size, 2);
});

test("routes distinct buttons on one source item ID to distinct outputs", () => {
  const mappings = [
    {
      itemId: "100",
      buttonName: "FirstExactButton",
      itemName: "First Workbook Output",
    },
    {
      itemId: "100",
      buttonName: "SecondExactButton",
      itemName: "Second Workbook Output",
    },
  ] as const;
  const sql = sqlFor(definition({ mappings }));

  assert.deepEqual(extractItemMappings(sql), [
    ["100", "FirstExactButton", "First Workbook Output"],
    ["100", "SecondExactButton", "Second Workbook Output"],
  ]);
  assert.match(sql, /CAST\(p\.item_id AS varchar\) = m\.item_id/);
  assert.match(sql, /p\.button_name = m\.button_name/);
});

test("escapes every DB-supplied mapping literal", () => {
  const sql = sqlFor(
    definition({
      mappings: [
        {
          itemId: "7' OR '1'='1",
          buttonName: "Chef'sButton",
          itemName: "Chef's Special",
        },
      ],
    }),
  );

  assert.match(
    sql,
    /\('7'' OR ''1''=''1', 'Chef''sButton', 'Chef''s Special'\)/,
  );
  assert.doesNotMatch(sql, /\('7' OR '1'='1'/);
});

test("rejects empty, duplicate, and conflicting exact-pair mappings", () => {
  assert.throws(
    () => validateDunnLtoExportDefinition(definition({ mappings: [] })),
    /at least one mapping/,
  );

  const mapping = {
    itemId: "100",
    buttonName: "TestButton",
    itemName: "Test Item",
  } as const;
  assert.throws(
    () =>
      validateDunnLtoExportDefinition(
        definition({ mappings: [mapping, mapping] }),
      ),
    /duplicate exact mapping/,
  );
  assert.throws(
    () =>
      validateDunnLtoExportDefinition(
        definition({
          mappings: [mapping, { ...mapping, itemName: "Other Item" }],
        }),
      ),
    /conflicting exact mapping/,
  );
  assert.throws(
    () =>
      validateDunnLtoExportDefinition(
        definition({
          mappings: [{ itemId: "100", buttonName: " ", itemName: "Item" }],
        }),
      ),
    /buttonName must be a nonempty string/,
  );
});

test("validates definition and requested effective-date bounds", () => {
  assert.throws(
    () =>
      validateDunnLtoExportDefinition(
        definition({ effectiveStartDate: "2026-02-30" }),
      ),
    /valid calendar date/,
  );
  assert.throws(
    () =>
      validateDunnLtoExportDefinition(
        definition({
          effectiveStartDate: "2026-10-01",
          effectiveEndDate: "2026-09-30",
        }),
      ),
    /must be on or before/,
  );
  assert.throws(
    () => sqlFor(definition(), "2026-07-31", "2026-08-01"),
    /startDate cannot be earlier/,
  );
  assert.throws(
    () => sqlFor(definition(), "2026-09-30", "2026-10-01"),
    /endDate cannot be later/,
  );
  assert.throws(
    () => sqlFor(definition(), "2026-09-01", "2026-08-31"),
    /startDate must be on or before endDate/,
  );
  assert.throws(
    () => sqlFor(definition(), "2026-08-01' OR true", "2026-08-31"),
    /YYYY-MM-DD/,
  );
});

test("formats the existing CSV contract and escapes cells", () => {
  const csv = dunnLtoExportTestUtils.rowsToCsv([
    {
      business_date: "2026-08-01",
      store_id: "001",
      item_id: "100",
      item_name: 'Chef "Special", Large',
      quantity: "2",
      net_sales: null,
    },
  ]);

  assert.equal(
    csv,
    [
      "business_date,store_id,item_id,item_name,quantity,net_sales",
      '"2026-08-01","001","100","Chef ""Special"", Large","2",""',
    ].join("\n"),
  );
});

test("scopes LTO rows by canonical store number and business date before aggregating", () => {
  const input = {
    definition: FALL_DEFINITION,
    startDate: "2026-08-01",
    endDate: "2026-08-31",
  };
  const sql = () =>
    buildDunnLtoDailyFrequencySql({ ...input, storeScope: "v2" });
  assert.throws(sql, /scope/i);
  runWithAccessExecution(
    adapterExecution("dunn_brothers", [
      { storeId: 21, startDate: "2026-08-05", endDateExclusive: "2026-08-24" },
    ]),
    () => {
      assert.match(
        sql(),
        /TRY_CAST\(n.canonical_store_id AS BIGINT\) AS store_number/,
      );
      assert.match(
        sql(),
        /WHERE \(\(p.store_number = 1 AND p.busi_date >= DATE '2026-08-05' AND p.busi_date < DATE '2026-08-24'\)\)\s+GROUP BY/,
      );
    },
  );
  const legacy = (storeScope: number[]) =>
    buildDunnLtoDailyFrequencySql({ ...input, storeScope });
  assert.match(
    legacy([31, 160]),
    /WHERE p.store_number IN \(31, 160\)\s+GROUP BY/,
  );
  assert.match(legacy([]), /WHERE FALSE\s+GROUP BY/);
  assert.throws(() => legacy([NaN]), /Invalid Dunn LTO store numbers/);
});
