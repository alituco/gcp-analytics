import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migrationSql = readFileSync(
  join(__dirname, "0028_dunn_lto_campaigns.sql"),
  "utf8",
);

type AliasDecision = Readonly<{
  targetItemId: string;
  sourceItemId: string;
  buttonName: string;
  status: "approved" | "rejected";
  reviewNote: string;
}>;

type FallItem = Readonly<{
  itemId: string;
  inclusionStatus: "included" | "pending";
  displayOrder: number;
}>;

const SUMMER_ALIAS_SEED =
  "), seed(target_item_id, source_item_id, button_name) AS (";
const FALL_ITEM_SEED = "), seed(\n  external_id,\n  item_id,";
const FALL_ALIAS_SEED =
  "), seed(target_item_id, source_item_id, button_name, status, review_note) AS (";

const expectedSummerPairs = [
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
] as const;

const expectedFallApprovedPairs = [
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
] as const;

const expectedFallPendingItemIds = [
  "5188",
  "5189",
  "5190",
  "5191",
  "5194",
  "5195",
  "5197",
  "5666",
  "6817",
  "6820",
] as const;

function unescapeSqlString(value: string): string {
  return value.replaceAll("''", "'");
}

function extractSeedStatement(seedSignature: string): string {
  const start = migrationSql.indexOf(seedSignature);
  if (start < 0) throw new Error(`Missing migration seed: ${seedSignature}`);

  const end = migrationSql.indexOf(";", start);
  if (end < 0) throw new Error(`Unterminated migration seed: ${seedSignature}`);

  return migrationSql.slice(start, end + 1);
}

function extractSeedValues(seedSignature: string, insertTable: string): string {
  const statement = extractSeedStatement(seedSignature);
  const valuesMarker = "\n  VALUES\n";
  const valuesStart = statement.indexOf(valuesMarker);
  if (valuesStart < 0) throw new Error(`Missing VALUES for ${seedSignature}`);

  const insertMarker = `\n)\nINSERT INTO public.${insertTable} (`;
  const valuesEnd = statement.indexOf(insertMarker, valuesStart);
  if (valuesEnd < 0) {
    throw new Error(`Malformed seed CTE before public.${insertTable}`);
  }

  return statement.slice(valuesStart + valuesMarker.length, valuesEnd);
}

function assertEverySeedRowParsed(values: string, parsedCount: number): void {
  const rowCount = values
    .split("\n")
    .filter((line) => /^\s*\(/.test(line)).length;
  assert.equal(
    parsedCount,
    rowCount,
    "every seed tuple must match the contract",
  );
}

function pairKeys(
  pairs: ReadonlyArray<readonly [itemId: string, buttonName: string]>,
): string[] {
  return pairs.map((pair) => JSON.stringify(pair)).sort();
}

function parseSummerAliases(): AliasDecision[] {
  const values = extractSeedValues(
    SUMMER_ALIAS_SEED,
    "dunn_lto_campaign_aliases",
  );
  const rows = Array.from(
    values.matchAll(
      /^\s*\(\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*\)\s*,?\s*$/gm,
    ),
    (match): AliasDecision => ({
      targetItemId: unescapeSqlString(match[1]),
      sourceItemId: unescapeSqlString(match[2]),
      buttonName: unescapeSqlString(match[3]),
      status: "approved",
      reviewNote: "",
    }),
  );
  assertEverySeedRowParsed(values, rows.length);
  return rows;
}

function parseFallItems(): FallItem[] {
  const values = extractSeedValues(FALL_ITEM_SEED, "dunn_lto_campaign_items");
  const rows = Array.from(
    values.matchAll(
      /^\s*\(\s*'(?:''|[^'])*'\s*,\s*'((?:''|[^'])*)'\s*,.*\s*,\s*'(included|pending)'\s*,\s*(\d+)\s*\)\s*,?\s*$/gm,
    ),
    (match): FallItem => ({
      itemId: unescapeSqlString(match[1]),
      inclusionStatus: match[2] as FallItem["inclusionStatus"],
      displayOrder: Number(match[3]),
    }),
  );
  assertEverySeedRowParsed(values, rows.length);
  return rows;
}

function parseFallAliases(): AliasDecision[] {
  const values = extractSeedValues(
    FALL_ALIAS_SEED,
    "dunn_lto_campaign_aliases",
  );
  const rows = Array.from(
    values.matchAll(
      /^\s*\(\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'(approved|rejected)'\s*,\s*(NULL|'(?:''|[^'])*')\s*\)\s*,?\s*$/gm,
    ),
    (match): AliasDecision => ({
      targetItemId: unescapeSqlString(match[1]),
      sourceItemId: unescapeSqlString(match[2]),
      buttonName: unescapeSqlString(match[3]),
      status: match[4] as AliasDecision["status"],
      reviewNote:
        match[5] === "NULL" ? "" : unescapeSqlString(match[5].slice(1, -1)),
    }),
  );
  assertEverySeedRowParsed(values, rows.length);
  return rows;
}

test("Summer seed contains the 14 approved exact item/button pairs", () => {
  const aliases = parseSummerAliases();
  const statement = extractSeedStatement(SUMMER_ALIAS_SEED);

  assert.equal(aliases.length, 14);
  assert.ok(
    aliases.every((alias) => alias.targetItemId === alias.sourceItemId),
  );
  assert.deepEqual(
    pairKeys(
      aliases.map((alias) => [alias.sourceItemId, alias.buttonName] as const),
    ),
    pairKeys(expectedSummerPairs),
  );
  assert.match(
    statement,
    /seed\.button_name,\s*'approved',\s*now\(\)/,
    "Summer aliases must be inserted as approved",
  );
});

test("Fall seed preserves 30 expected items, 20 included, and 10 pending", () => {
  const items = parseFallItems();
  const pendingItems = items.filter(
    (item) => item.inclusionStatus === "pending",
  );
  const includedItems = items.filter(
    (item) => item.inclusionStatus === "included",
  );

  assert.equal(items.length, 30);
  assert.equal(new Set(items.map((item) => item.itemId)).size, 30);
  assert.equal(includedItems.length, 20);
  assert.equal(pendingItems.length, 10);
  assert.deepEqual(
    pendingItems.map((item) => item.itemId).sort(),
    [...expectedFallPendingItemIds].sort(),
  );
  assert.deepEqual(
    items.map((item) => item.displayOrder).sort((left, right) => left - right),
    Array.from({ length: 30 }, (_, index) => index + 1),
  );
});

test("Fall seed approves only the 24 reviewed pairs and rejects Pistachio", () => {
  const items = parseFallItems();
  const aliases = parseFallAliases();
  const approved = aliases.filter((alias) => alias.status === "approved");
  const rejected = aliases.filter((alias) => alias.status === "rejected");
  const inclusionByItemId = new Map(
    items.map((item) => [item.itemId, item.inclusionStatus]),
  );

  assert.equal(approved.length, 24);
  assert.ok(
    approved.every((alias) => alias.targetItemId === alias.sourceItemId),
  );
  assert.deepEqual(
    pairKeys(
      approved.map((alias) => [alias.sourceItemId, alias.buttonName] as const),
    ),
    pairKeys(expectedFallApprovedPairs),
  );
  assert.ok(
    approved.every(
      (alias) => inclusionByItemId.get(alias.targetItemId) === "included",
    ),
    "approved aliases must target included workbook items",
  );

  assert.deepEqual(
    rejected.map((alias) => ({
      targetItemId: alias.targetItemId,
      sourceItemId: alias.sourceItemId,
      buttonName: alias.buttonName,
      hasReviewNote: alias.reviewNote.length > 0,
    })),
    [
      {
        targetItemId: "3932",
        sourceItemId: "3932",
        buttonName: "PistachioMuffin",
        hasReviewNote: true,
      },
    ],
  );
});

test("schema enforces exact-pair uniqueness and published revision immutability", () => {
  assert.match(migrationSql, /^BEGIN;/);
  assert.match(migrationSql, /COMMIT;\s*$/);
  assert.match(
    migrationSql,
    /CONSTRAINT dunn_lto_campaign_aliases_exact_pair_uq\s+UNIQUE \(revision_id, source_item_id, button_name\)/,
  );
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX IF NOT EXISTS dunn_lto_campaign_revisions_one_published_idx\s+ON public\.dunn_lto_campaign_revisions \(campaign_id\)\s+WHERE status = 'published'/,
  );
  assert.match(
    migrationSql,
    /IF OLD\.status = 'published' THEN[\s\S]*?IF NEW\.status <> 'superseded'[\s\S]*?IS DISTINCT FROM[\s\S]*?RAISE EXCEPTION 'published Dunn LTO revision content is immutable'/,
  );
  assert.match(
    migrationSql,
    /CREATE TRIGGER dunn_lto_campaign_revisions_immutability_trg\s+BEFORE UPDATE OR DELETE ON public\.dunn_lto_campaign_revisions\s+FOR EACH ROW EXECUTE FUNCTION public\.dunn_lto_guard_revision_immutability\(\)/,
  );
  assert.match(
    migrationSql,
    /CREATE TRIGGER dunn_lto_campaign_items_draft_only_trg\s+BEFORE INSERT OR UPDATE OR DELETE ON public\.dunn_lto_campaign_items\s+FOR EACH ROW EXECUTE FUNCTION public\.dunn_lto_require_draft_revision\(\)/,
  );
  assert.match(
    migrationSql,
    /CREATE TRIGGER dunn_lto_campaign_aliases_draft_only_trg\s+BEFORE INSERT OR UPDATE OR DELETE ON public\.dunn_lto_campaign_aliases\s+FOR EACH ROW EXECUTE FUNCTION public\.dunn_lto_require_draft_revision\(\)/,
  );
  assert.match(
    migrationSql,
    /refusing to merge Dunn LTO seeds into a pre-existing draft revision 1/,
  );
  assert.match(migrationSql, /publish_reason text/);
  assert.match(migrationSql, /archive_reason text/);
});
