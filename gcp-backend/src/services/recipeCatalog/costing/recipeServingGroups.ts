import { createHash } from "node:crypto";
import type { RecipeFlag } from "./recipeFlags";

export type ServingGroup = {
  id: string;
  expectedRevision: string;
  perWorkbookUnit?: string;
  memberIds: string[];
  needsYieldFor: RecipeFlag["allowedUnits"];
};

function digest(values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function recipeServingGroups(
  flags: RecipeFlag[],
  date: string,
): ServingGroup[] {
  const buckets = new Map<string, RecipeFlag[]>();
  for (const flag of flags) {
    if (
      !flag.servingReview ||
      flag.kind !== "portion" ||
      flag.portionGroup ||
      flag.purchasePortion ||
      !flag.subRecipeId ||
      !flag.position ||
      !flag.componentId ||
      !flag.workbookLine?.unit ||
      !flag.workbookLine.quantity ||
      !flag.currentAmount ||
      flag.recipeSource.kind !== "menu" ||
      flag.targetSource.kind !== "prep" ||
      flag.recipeSource.workbookId !== flag.recipeId ||
      flag.targetSource.workbookId !== flag.subRecipeId
    )
      continue;
    const id =
      "serving:" +
      digest([
        flag.subRecipeId,
        flag.servingReview.ruleId,
        flag.workbookLine.file,
        flag.workbookLine.sheet,
        flag.workbookLine.unit,
        flag.servingReview.perWorkbookUnit
          ? ["per-workbook-unit", flag.servingReview.perWorkbookUnit]
          : [flag.workbookLine.quantity, flag.currentAmount],
        flag.allowedUnits,
      ]);
    const existing = buckets.get(id);
    if (existing) existing.push(flag);
    else buckets.set(id, [flag]);
  }
  const groups: ServingGroup[] = [];
  for (const [id, members] of buckets) {
    if (
      members.length < 2 ||
      new Set(members.map((flag) => flag.recipeId)).size !== members.length
    )
      continue;
    members.sort((a, b) => a.id.localeCompare(b.id));
    groups.push({
      id,
      ...(members[0].servingReview!.perWorkbookUnit && {
        perWorkbookUnit: members[0].servingReview!.perWorkbookUnit,
      }),
      expectedRevision: digest([
        date,
        id,
        members.map((flag) => [
          flag.id,
          flag.expectedRevision,
          flag.position,
          flag.workbookLine?.row,
          flag.workbookLine?.quantity,
          flag.recipeName,
          flag.targetName,
          flag.prepInputs,
          flag.servingReview!.prepRevision,
          flag.servingReview!.needsYieldFor,
        ]),
      ]),
      needsYieldFor: members[0].servingReview!.needsYieldFor,
      memberIds: members.map((flag) => flag.id),
    });
  }
  return groups;
}
