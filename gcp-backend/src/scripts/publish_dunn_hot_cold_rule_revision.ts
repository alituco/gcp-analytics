import { createHash } from "node:crypto";

import { pool } from "../config/db";
import { getPublishedDunnHotColdRuleSet } from "../repositories/dunnHotCold.repo";
import type { DunnHotColdRule } from "../services/dunn/dunnHotColdAthena.service";
import { DUNN_HOT_COLD_REVIEWED_RULES } from "../services/dunn/dunnHotColdReviewedRules";
import {
  publishDunnHotColdRules,
  type DunnHotColdWorkbookInspection,
  type DunnHotColdWorkbookRule,
} from "./import_dunn_hot_cold_rules";

function ruleKey(rule: Pick<DunnHotColdRule, "itemId" | "buttonName">): string {
  return `${rule.itemId}\u0000${rule.buttonName.trim().toLowerCase()}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function contentHash(rules: readonly DunnHotColdRule[]): string {
  const digest = createHash("sha256");
  for (const rule of rules) {
    digest.update(rule.itemId);
    digest.update("\u0000");
    digest.update(rule.buttonName.trim().toLowerCase());
    digest.update("\u0000");
    digest.update(rule.drinkName ?? "");
    digest.update("\u0000");
    digest.update(rule.classification);
    digest.update("\n");
  }
  return digest.digest("hex");
}

export function buildReviewedDunnHotColdRules(
  baseRules: readonly DunnHotColdRule[],
  reviewedRules: readonly DunnHotColdRule[] = DUNN_HOT_COLD_REVIEWED_RULES,
): DunnHotColdWorkbookRule[] {
  const merged = new Map<string, DunnHotColdWorkbookRule>();
  for (const rule of baseRules) {
    merged.set(ruleKey(rule), { ...rule, sourceRowCount: 1 });
  }
  for (const rule of reviewedRules) {
    merged.set(ruleKey(rule), { ...rule, sourceRowCount: 1 });
  }
  return [...merged.values()].sort(
    (left, right) =>
      left.itemId.localeCompare(right.itemId, "en", { numeric: true }) ||
      left.buttonName.localeCompare(right.buttonName),
  );
}

export function buildReviewedRuleInspection(
  baseRules: readonly DunnHotColdRule[],
): DunnHotColdWorkbookInspection {
  const rules = buildReviewedDunnHotColdRules(baseRules);
  const reviewedSource = JSON.stringify(DUNN_HOT_COLD_REVIEWED_RULES);
  const counts = { hot: 0, cold: 0, variable: 0, excluded: 0 };
  for (const rule of rules) counts[rule.classification] += 1;
  return {
    sourcePath: "reviewed-code-rules",
    sourceFilename: "dunn-hot-cold-reviewed-rules-2026-09-22",
    sourceSha256: sha256(reviewedSource),
    contentHash: contentHash(rules),
    sourceRowCount: rules.length,
    parentRowCount: rules.length,
    mappingRowCount: DUNN_HOT_COLD_REVIEWED_RULES.length,
    rules,
    reviewCandidates: [],
    counts,
  };
}

export function assertReviewedRuleTargetSafe(input: {
  apply: boolean;
  allowProduction: boolean;
  environment: string;
}): void {
  const environment = input.environment.trim().toLowerCase();
  if (
    input.apply &&
    ["production", "prod"].includes(environment) &&
    !input.allowProduction
  ) {
    throw new Error(
      "Refusing a production reviewed-rule publication without --allow-production",
    );
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const allowProduction = process.argv.includes("--allow-production");
  const environment = String(process.env.APP_ENV ?? process.env.NODE_ENV ?? "")
    .trim()
    .toLowerCase();
  assertReviewedRuleTargetSafe({ apply, allowProduction, environment });
  const current = await getPublishedDunnHotColdRuleSet();
  if (!current) throw new Error("No published Dunn hot/cold rule set exists");
  const inspection = buildReviewedRuleInspection(current.rules);
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        baseVersion: current.version,
        reviewedRules: DUNN_HOT_COLD_REVIEWED_RULES.length,
        finalRules: inspection.rules.length,
        counts: inspection.counts,
        contentHash: inspection.contentHash,
      },
      null,
      2,
    ),
  );
  if (!apply) return;
  const result = await publishDunnHotColdRules(inspection, {
    version: "reviewed-2026-09-22-v3",
    label: "Reviewed Dunn item pairs through Sep 22, 2026 (revision 3)",
    effectiveStartDate: current.effectiveStartDate,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
