import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import ExcelJS from "exceljs";
import type { PoolClient, QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  addWorkbookRuleCandidate,
  inspectDunnHotColdWorkbook,
  publishDunnHotColdRules,
  workbookDrinkTypeToClassification,
  type DunnHotColdWorkbookInspection,
  type DunnHotColdWorkbookRule,
} from "./import_dunn_hot_cold_rules";

test("normalizes the workbook drink classifications conservatively", () => {
  assert.equal(workbookDrinkTypeToClassification("HOT"), "hot");
  assert.equal(workbookDrinkTypeToClassification(" cold "), "cold");
  assert.equal(workbookDrinkTypeToClassification("Varies"), "variable");
  assert.equal(workbookDrinkTypeToClassification("#N/A"), "excluded");
  assert.equal(workbookDrinkTypeToClassification(""), "excluded");
});

test("uses the exact item ID and button name and rejects conflicts", () => {
  const rules = new Map<string, DunnHotColdWorkbookRule>();
  addWorkbookRuleCandidate(rules, {
    itemId: "3279",
    buttonName: "MBrewedCoffee",
    classification: "hot",
  });
  addWorkbookRuleCandidate(rules, {
    itemId: "3279",
    buttonName: "MColdBrew",
    classification: "cold",
  });
  addWorkbookRuleCandidate(rules, {
    itemId: "3279",
    buttonName: "mbrewedcoffee",
    classification: "hot",
  });

  assert.equal(rules.size, 2);
  assert.equal(
    [...rules.values()].find((rule) => rule.buttonName === "MBrewedCoffee")
      ?.sourceRowCount,
    2,
  );
  assert.throws(
    () =>
      addWorkbookRuleCandidate(rules, {
        itemId: "3279",
        buttonName: "MBrewedCoffee",
        classification: "cold",
      }),
    /Conflicting workbook classifications/,
  );
});

test("streams Data Original into reviewed beverage and exclusion rules", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dunn-hot-cold-rules-"));
  const workbookPath = join(directory, "rules.xlsx");
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Summary").addRow(["ignored"]);
    const mapping = workbook.addWorksheet("Mapping");
    mapping.addRow([
      "Product",
      "Code",
      "Avg/Store",
      "# Stores",
      "Total # Sold",
      "$ Sold",
      "Price",
      "Sales Mix",
      "Product Mix",
      "Type",
    ]);
    mapping.addRow([
      "Large Brewed Coffee",
      "3280",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "HOT",
    ]);
    mapping.addRow([
      "Large Red Bull Infusion Berry Blast",
      "4771",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "COLD",
    ]);
    mapping.addRow([
      "Large Latte Honey Spiced",
      "3458",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "Varies",
    ]);
    mapping.addRow([
      "Ambiguous Cold Drink",
      "9000",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "COLD",
    ]);
    const source = workbook.addWorksheet("Data Original");
    const addSourceRow = (
      rowType: string,
      itemId: string,
      buttonName: string,
      drinkType: string,
    ) => {
      const row: unknown[] = [];
      row[4] = rowType;
      row[7] = itemId;
      row[8] = buttonName;
      row[13] = drinkType;
      source.addRow(row);
    };
    addSourceRow("item", "3280", "LBrewedCoffee", "HOT");
    addSourceRow("item", "3280", "LBrewedCoffee", "HOT");
    addSourceRow("item", "3280", "MColdBrew", "HOT");
    addSourceRow("modifier", "3985", "Hot/Steamed", "#N/A");
    addSourceRow("item", "4771", "LBerryBlastRedBullInfusion", "COLD");
    addSourceRow("item", "3954", "Bacon&CheddarBurrito", "#N/A");
    addSourceRow("item", "3458", "LHoneySpicedLatte", "Varies");
    addSourceRow("item", "9000", "ColdAliasA", "COLD");
    addSourceRow("item", "9000", "ColdAliasB", "COLD");
    await workbook.xlsx.writeFile(workbookPath);

    const inspection = await inspectDunnHotColdWorkbook(workbookPath);
    assert.equal(inspection.sourceRowCount, 9);
    assert.equal(inspection.parentRowCount, 8);
    assert.equal(inspection.mappingRowCount, 4);
    assert.equal(inspection.rules.length, 4);
    assert.deepEqual(inspection.counts, {
      hot: 1,
      cold: 1,
      variable: 1,
      excluded: 1,
    });
    assert.equal(
      inspection.rules.find((rule) => rule.itemId === "3280")?.sourceRowCount,
      2,
    );
    assert.equal(
      inspection.rules.find((rule) => rule.itemId === "3280")?.drinkName,
      "Large Brewed Coffee",
    );
    assert.deepEqual(
      inspection.reviewCandidates.find(
        (candidate) => candidate.buttonName === "MColdBrew",
      ),
      {
        itemId: "3280",
        buttonName: "MColdBrew",
        drinkName: "Large Brewed Coffee",
        classification: "hot",
        sourceRowCount: 1,
        reason: "secondary_item_id_pair",
      },
    );
    assert.equal(
      inspection.rules.some((rule) => rule.itemId === "9000"),
      false,
    );
    assert.deepEqual(
      inspection.reviewCandidates
        .filter((candidate) => candidate.itemId === "9000")
        .map((candidate) => [candidate.buttonName, candidate.reason]),
      [
        ["ColdAliasA", "ambiguous_top_pair"],
        ["ColdAliasB", "ambiguous_top_pair"],
      ],
    );
    assert.equal(
      inspection.rules.find((rule) => rule.itemId === "3954")?.drinkName,
      null,
    );
    assert.match(inspection.sourceSha256, /^[0-9a-f]{64}$/);
    assert.match(inspection.contentHash, /^[0-9a-f]{64}$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const existingInspection: DunnHotColdWorkbookInspection = {
  sourcePath: "/safe/rules.xlsx",
  sourceFilename: "rules.xlsx",
  sourceSha256: "a".repeat(64),
  contentHash: "b".repeat(64),
  sourceRowCount: 4,
  parentRowCount: 3,
  mappingRowCount: 3,
  rules: [],
  reviewCandidates: [],
  counts: { hot: 1, cold: 1, variable: 1, excluded: 0 },
};

function existingRuleSetClient(
  overrides: Partial<{
    version: string;
    label: string;
    status: "draft" | "published" | "superseded";
    effective_start_date: string;
    effective_end_date: string | null;
    source_filename: string;
    source_sha256: string;
  }> = {},
): { client: PoolClient; calls: string[] } {
  const calls: string[] = [];
  const existing = {
    id: "9",
    version: `workbook-${existingInspection.contentHash.slice(0, 12)}`,
    label: "Dunn hot/cold mapping from rules.xlsx",
    status: "published" as const,
    effective_start_date: "2026-01-01",
    effective_end_date: null,
    source_filename: "rules.xlsx",
    source_sha256: existingInspection.sourceSha256,
    ...overrides,
  };
  const client = {
    query: async (query: string | QueryConfig) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push(sql);
      if (
        sql.includes("FROM public.dunn_hot_cold_rule_sets") &&
        sql.includes("WHERE content_hash")
      ) {
        return { rows: [existing], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  return { client, calls };
}

test("identical published rule metadata is the only idempotent success", async (t) => {
  const { client, calls } = existingRuleSetClient();
  t.mock.method(pool, "connect", async () => client);

  const result = await publishDunnHotColdRules(existingInspection, {
    version: null,
    label: null,
    effectiveStartDate: "2026-01-01",
  });
  assert.deepEqual(result, {
    ruleSetId: 9,
    created: false,
    version: `workbook-${existingInspection.contentHash.slice(0, 12)}`,
  });
  assert.ok(calls.includes("COMMIT"));
  assert.equal(calls.includes("ROLLBACK"), false);
});

test("existing content is rejected when metadata differs or it is superseded", async (t) => {
  const { client, calls } = existingRuleSetClient({
    status: "superseded",
    effective_start_date: "2026-02-01",
  });
  t.mock.method(pool, "connect", async () => client);

  await assert.rejects(
    () =>
      publishDunnHotColdRules(existingInspection, {
        version: null,
        label: null,
        effectiveStartDate: "2026-01-01",
      }),
    /status is superseded, not published; effective start date differs/,
  );
  assert.ok(calls.includes("ROLLBACK"));
  assert.equal(calls.includes("COMMIT"), false);
});
