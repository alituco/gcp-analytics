import type {
  DunnHotColdRawSourceRow,
  DunnHotColdRule,
  DunnHotColdSourceReadiness,
  DunnHotColdSourceRow,
} from "./dunnHotColdAthena.service";
import {
  isDunnColdModifierName,
  isDunnHotModifierName,
  isDunnKnownNonBeverage,
} from "./dunnHotColdModifiers";

export type DunnHotColdProcessedSourceWeek = Readonly<{
  rows: DunnHotColdSourceRow[];
  readiness: DunnHotColdSourceReadiness;
}>;

function key(parts: readonly unknown[]): string {
  return JSON.stringify(parts);
}

function receiptKey(row: DunnHotColdRawSourceRow): string {
  return [
    row.storeIdNum,
    row.businessDate,
    `check:${row.checkNum}`,
    `order:${row.orderNum}`,
    `timeslip:${row.timeslipId}`,
  ].join("|");
}

function physicalKey(row: DunnHotColdRawSourceRow): string {
  return key([receiptKey(row), row.itemJn]);
}

function payloadKey(row: DunnHotColdRawSourceRow): string {
  return key([
    row.parentJn,
    row.itemId,
    row.itemName,
    row.quantity,
    row.netSalesCents,
  ]);
}

function newestRows(
  rows: readonly DunnHotColdRawSourceRow[],
): DunnHotColdRawSourceRow[] {
  const dated = rows
    .map((row) => row.sourceIngestedAt)
    .filter((value): value is string => Boolean(value));
  if (dated.length === 0) return [...rows];
  const latest = dated.sort().at(-1) ?? null;
  return rows.filter((row) => row.sourceIngestedAt === latest);
}

function latestDistinctRows(
  rawRows: readonly DunnHotColdRawSourceRow[],
): DunnHotColdRawSourceRow[] {
  const grouped = new Map<string, DunnHotColdRawSourceRow[]>();
  for (const row of rawRows) {
    if (row.itemJn == null) continue;
    const groupKey = physicalKey(row);
    const group = grouped.get(groupKey) ?? [];
    group.push(row);
    grouped.set(groupKey, group);
  }

  const latest: DunnHotColdRawSourceRow[] = [];
  for (const candidates of grouped.values()) {
    const distinct = new Map<string, DunnHotColdRawSourceRow>();
    for (const row of newestRows(candidates)) {
      distinct.set(payloadKey(row), row);
    }
    latest.push(...distinct.values());
  }
  return latest;
}

function removeExactZeroJnShadows(
  latestRows: readonly DunnHotColdRawSourceRow[],
): DunnHotColdRawSourceRow[] {
  const byReceipt = new Map<string, DunnHotColdRawSourceRow[]>();
  for (const row of latestRows) {
    const rows = byReceipt.get(receiptKey(row)) ?? [];
    rows.push(row);
    byReceipt.set(receiptKey(row), rows);
  }
  return latestRows.filter((candidate) => {
    if (candidate.itemJn !== "0") return true;
    return !(byReceipt.get(receiptKey(candidate)) ?? []).some(
      (realItem) =>
        realItem.itemJn !== "0" &&
        realItem.parentJn === candidate.parentJn &&
        realItem.itemId === candidate.itemId &&
        realItem.itemName === candidate.itemName &&
        realItem.quantity === candidate.quantity &&
        realItem.netSalesCents === candidate.netSalesCents,
    );
  });
}

function conflictingPhysicalKeyCount(
  rows: readonly DunnHotColdRawSourceRow[],
): number {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.itemJn == null || row.storeIdNum <= 0) continue;
    const rowKey = physicalKey(row);
    counts.set(rowKey, (counts.get(rowKey) ?? 0) + 1);
  }
  return [...counts.values()].filter((count) => count > 1).length;
}

function ruleKey(itemId: string, itemName: string): string {
  return key([itemId, itemName.trim().toLowerCase()]);
}

/**
 * Replays the parent/modifier classifier from a rules-independent local
 * snapshot. It intentionally mirrors the production Athena classifier so the
 * same extract can be reused after mapping changes without another scan.
 */
export function classifyDunnHotColdRawWeek(
  rawRows: readonly DunnHotColdRawSourceRow[],
  rules: readonly DunnHotColdRule[],
): DunnHotColdProcessedSourceWeek {
  const ruleByItem = new Map(
    rules.map((rule) => [ruleKey(rule.itemId, rule.buttonName), rule] as const),
  );
  const latest = removeExactZeroJnShadows(latestDistinctRows(rawRows));
  const conflictCount = conflictingPhysicalKeyCount(latest);
  const modifiersByParent = new Map<string, DunnHotColdRawSourceRow[]>();
  for (const row of latest) {
    if (row.parentJn == null) continue;
    const parentKey = key([receiptKey(row), row.parentJn]);
    const modifiers = modifiersByParent.get(parentKey) ?? [];
    modifiers.push(row);
    modifiersByParent.set(parentKey, modifiers);
  }

  const rows: DunnHotColdSourceRow[] = [];
  for (const parent of latest) {
    if (
      parent.parentJn != null ||
      parent.itemJn == null ||
      parent.storeIdNum <= 0
    ) {
      continue;
    }
    if (isDunnKnownNonBeverage(parent.itemId, parent.itemName)) continue;
    const modifiers =
      modifiersByParent.get(key([receiptKey(parent), parent.itemJn])) ?? [];
    const modifierNames = new Set(
      modifiers.map((modifier) => modifier.itemName.trim().toLowerCase()),
    );
    const hasIced = [...modifierNames].some(isDunnColdModifierName);
    const hasHot = [...modifierNames].some(isDunnHotModifierName);
    const rule = ruleByItem.get(ruleKey(parent.itemId, parent.itemName));

    let classification: DunnHotColdSourceRow["classification"];
    let classificationMethod: DunnHotColdSourceRow["classificationMethod"];
    if (hasIced && hasHot) {
      classification = "unclassified";
      classificationMethod = "conflicting_modifiers";
    } else if (hasIced) {
      classification = "cold";
      classificationMethod = "explicit_cold";
    } else if (hasHot) {
      classification = "hot";
      classificationMethod = "explicit_hot";
    } else if (
      rule?.classification === "hot" ||
      rule?.classification === "cold"
    ) {
      classification = rule.classification;
      classificationMethod = "fixed_rule";
    } else if (rule?.classification === "variable") {
      classification = "unclassified";
      classificationMethod = "variable_missing_modifier";
    } else {
      classification = "unclassified";
      classificationMethod = "unmapped";
    }

    if (rule?.classification === "excluded" && !hasIced && !hasHot) continue;
    rows.push({
      businessDate: parent.businessDate,
      storeIdNum: parent.storeIdNum,
      receiptKey: receiptKey(parent),
      itemJn: parent.itemJn,
      itemId: parent.itemId,
      itemName: parent.itemName,
      drinkName: rule?.drinkName ?? null,
      classification,
      classificationMethod,
      quantity: parent.quantity,
      parentNetSalesCents: parent.netSalesCents,
      modifierNetSalesCents: modifiers.reduce(
        (total, modifier) => total + modifier.netSalesCents,
        0,
      ),
      sourceIngestedAt: parent.sourceIngestedAt,
    });
  }

  const ingestedAtValues = rawRows
    .map((row) => row.sourceIngestedAt)
    .filter((value): value is string => Boolean(value))
    .sort();
  return {
    rows,
    readiness: {
      sourceDayCount: new Set(rawRows.map((row) => row.businessDate)).size,
      sourceRowCount: rawRows.length,
      sourceConflictingPhysicalKeyCount: conflictCount,
      sourceMaxIngestedAt: ingestedAtValues.at(-1) ?? null,
    },
  };
}
