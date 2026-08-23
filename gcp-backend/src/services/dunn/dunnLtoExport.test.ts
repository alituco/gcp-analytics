import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnLtoDailyFrequencySql,
  dunnLtoExportTestUtils,
  getDunnLtoCampaignDefinition,
} from "./dunnLtoExport.service";

type ItemPair = readonly [itemId: string, buttonName: string];
type ItemMapping = readonly [
  itemId: string,
  buttonName: string,
  itemName: string,
];

const EXPECTED_SUMMER_PAIRS: readonly ItemPair[] = [
  ["6714", "SButterflyCitrusSpritz"],
  ["6715", "MButterflyCitrusSpritz"],
  ["6713", "LButterflyCitrusSpritz"],
  ["6716", "XLButterflyCitrusSpritz"],
  ["6720", "SButterscotchBarrelFizz"],
  ["6721", "MButterscotchBarrelFizz"],
  ["6719", "LButterscotchBarrelFizz"],
  ["6722", "XLButterscotchBarrelFizz"],
  ["6708", "SEspressotini"],
  ["6709", "MEspressotini"],
  ["6707", "LEspressotini"],
  ["6710", "XLEspressotini"],
  ["6723", "NewYorkSwirl"],
  ["3952", "CinnamonTwist"],
];

const EXPECTED_FALL_PAIRS: readonly ItemPair[] = [
  ["6771", "MDirtySodaCaramelApple"],
  ["6770", "LDirtySodaCaramelApple"],
  ["6773", "XLDirtySodaCaramelApple"],
  ["5183", "SPumpkinPieLatte"],
  ["5184", "MPumpkinPieLatte"],
  ["5182", "LPumpkinPieLatte"],
  ["5185", "XLPumpkinPieLatte"],
  ["3932", "PumpkinMuffin"],
  ["5668", "SPumpkinPieNirvana"],
  ["5667", "LPumpkinPieNirvana"],
  ["5669", "XLPumpkinPieNirvana"],
  ["5196", "MPumpkinPieNitroNirvana"],
  ["5250", "SBrownButterPumpkinShakenColdBrew"],
  ["5250", "SBrownButterPumpkinShakenColdBrewwithOatSoftWhip"],
  ["5251", "MBrownButterPumpkinShakenColdBrew"],
  ["5251", "MBrownButterPumpkinShakenColdBrewwithOatSoftWhip"],
  ["5249", "LBrownButterPumpkinShakenColdBrew"],
  ["5249", "LBrownButterPumpkinShakenColdBrewwithOatSoftWhip"],
  ["5252", "XLBrownButterPumpkinShakenColdBrew"],
  ["6775", "ChickenWaffleSandwich"],
  ["6775", "ChickenSausageSandwich"],
  ["6822", "1#ElSalvador2026"],
  ["6818", "1/2#ElSalvador2026"],
  ["6819", "1/4#ElSalvador2026"],
];

const OMITTED_UNOBSERVED_FALL_IDS = [
  "5189",
  "5190",
  "5188",
  "5191",
  "5666",
  "5195",
  "5194",
  "5197",
  "6820",
  "6817",
] as const;

const EXPECTED_FALL_ITEM_NAMES = new Map<string, string>([
  ["6771", "M Dirty Soda Caramel Apple"],
  ["6770", "L Dirty Soda Caramel Apple"],
  ["6773", "XL Dirty Soda Caramel Apple"],
  ["5183", "S Latte Pumpkin Pie"],
  ["5184", "M Latte Pumpkin Pie"],
  ["5182", "L Latte Pumpkin Pie"],
  ["5185", "XL Latte Pumpkin Pie"],
  ["3932", "Muffin Pumpkin"],
  ["5668", "S Nirvana Pumpkin Pie"],
  ["5667", "L Nirvana Pumpkin Pie"],
  ["5669", "XL Nirvana Pumpkin Pie"],
  ["5196", "M Nitro Nirvana Pumpkin Pie"],
  ["5250", "S Shaken Brown Butter Pumpkin Cold Brew"],
  ["5251", "M Shaken Brown Butter Pumpkin Cold Brew"],
  ["5249", "L Shaken Brown Butter Pumpkin Cold Brew"],
  ["5252", "XL Shaken Brown Butter Pumpkin Cold Brew"],
  ["6775", "Waffle, Cheddar, Egg, Chicken Sausage Sandwich"],
  ["6822", "1# Beans El Salvador"],
  ["6818", "1/2# Beans El Salvador"],
  ["6819", "1/4# Beans El Salvador"],
]);

function sortedPairKeys(pairs: readonly ItemPair[]): string[] {
  return pairs.map(([itemId, buttonName]) => `${itemId}\0${buttonName}`).sort();
}

function extractItemMappings(sql: string): ItemMapping[] {
  return Array.from(
    sql.matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/g),
    (match) => [match[1], match[2], match[3]] as const,
  );
}

function extractItemPairs(sql: string): ItemPair[] {
  return extractItemMappings(sql).map(([itemId, buttonName]) => [
    itemId,
    buttonName,
  ]);
}

test("normalizes replacement Dunn site IDs before grouping the LTO export", () => {
  const sql = buildDunnLtoDailyFrequencySql({
    campaign: "summer_2026",
    startDate: "2026-06-01",
    endDate: "2026-08-12",
  });

  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /WHEN trim\(p\.site_id\) = '1601' THEN '160'/,
  );
  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /regexp_like\(lower\(trim\(p\.site_id\)\), '\^new\[0-9\]\+\$'\)/,
  );
  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /regexp_extract\(trim\(p\.site_id\), '\(\[0-9\]\+\)\$', 1\)/,
  );
  assert.match(sql, /AS canonical_store_id/);
  assert.match(sql, /p\.canonical_store_id AS store_id/);
  assert.match(sql, /GROUP BY\s+p\.busi_date,\s+p\.canonical_store_id,/);
  assert.doesNotMatch(sql, /p\.site_id AS store_id/);
});

test("retains exact LTO item ID and button-name matching", () => {
  const sql = buildDunnLtoDailyFrequencySql({
    campaign: "fall_2026",
    startDate: "2026-08-01",
    endDate: "2026-08-31",
  });

  assert.match(sql, /CAST\(p\.item_id AS varchar\) = m\.item_id/);
  assert.match(sql, /p\.button_name = m\.button_name/);
});

test("keeps the Summer and Fall campaign item maps strictly separated", () => {
  const summerPairs = extractItemPairs(
    buildDunnLtoDailyFrequencySql({
      campaign: "summer_2026",
      startDate: "2026-06-01",
      endDate: "2026-06-30",
    }),
  );
  const fallPairs = extractItemPairs(
    buildDunnLtoDailyFrequencySql({
      campaign: "fall_2026",
      startDate: "2026-08-01",
      endDate: "2026-08-31",
    }),
  );

  assert.deepEqual(
    sortedPairKeys(summerPairs),
    sortedPairKeys(EXPECTED_SUMMER_PAIRS),
  );
  assert.deepEqual(
    sortedPairKeys(fallPairs),
    sortedPairKeys(EXPECTED_FALL_PAIRS),
  );

  const summerPairKeys = new Set(sortedPairKeys(summerPairs));
  assert.deepEqual(
    sortedPairKeys(fallPairs).filter((pair) => summerPairKeys.has(pair)),
    [],
  );
});

test("keeps campaign date boundaries separate", () => {
  assert.equal(
    getDunnLtoCampaignDefinition("summer_2026").minDate,
    "2026-06-01",
  );
  assert.equal(getDunnLtoCampaignDefinition("fall_2026").minDate, "2026-08-01");
  assert.throws(
    () =>
      buildDunnLtoDailyFrequencySql({
        campaign: "fall_2026",
        startDate: "2026-07-31",
        endDate: "2026-08-01",
      }),
    /cannot be earlier than 2026-08-01/,
  );
});

test("uses exactly the 24 approved observed Fall item/button pairs", () => {
  const sql = buildDunnLtoDailyFrequencySql({
    campaign: "fall_2026",
    startDate: "2026-08-01",
    endDate: "2026-08-31",
  });
  const pairs = extractItemPairs(sql);
  const itemIds = new Set(pairs.map(([itemId]) => itemId));

  assert.equal(pairs.length, 24);
  assert.equal(itemIds.size, 20);
  assert.deepEqual(sortedPairKeys(pairs), sortedPairKeys(EXPECTED_FALL_PAIRS));
  assert.equal(
    pairs.some(([, buttonName]) => buttonName === "PistachioMuffin"),
    false,
  );
  for (const itemId of OMITTED_UNOBSERVED_FALL_IDS) {
    assert.equal(
      itemIds.has(itemId),
      false,
      `unexpected Fall item ID ${itemId}`,
    );
  }
});

test("rolls approved Fall aliases up to the workbook item names", () => {
  const mappings = extractItemMappings(
    buildDunnLtoDailyFrequencySql({
      campaign: "fall_2026",
      startDate: "2026-08-01",
      endDate: "2026-08-31",
    }),
  );

  assert.equal(EXPECTED_FALL_ITEM_NAMES.size, 20);
  for (const [itemId, , itemName] of mappings) {
    assert.equal(
      itemName,
      EXPECTED_FALL_ITEM_NAMES.get(itemId),
      `unexpected workbook item name for ${itemId}`,
    );
  }
  assert.equal(new Set(mappings.map(([, , itemName]) => itemName)).size, 20);
});

test("rejects missing or unsupported LTO campaigns", () => {
  assert.throws(
    () =>
      buildDunnLtoDailyFrequencySql({
        campaign: "winter_2026" as never,
        startDate: "2026-06-01",
        endDate: "2026-06-30",
      }),
    /campaign/i,
  );
  assert.throws(
    () =>
      buildDunnLtoDailyFrequencySql({
        startDate: "2026-06-01",
        endDate: "2026-06-30",
      } as never),
    /campaign/i,
  );
});

test("rejects unsafe export dates", () => {
  assert.throws(() =>
    buildDunnLtoDailyFrequencySql({
      campaign: "fall_2026",
      startDate: "2026-06-01' OR true",
      endDate: "2026-08-12",
    }),
  );
});
