import type { PoolClient } from "pg";
import { recipeServingGroups } from "../services/recipeCatalog/costing/recipeServingGroups";
import { listRecipeFlags } from "./recipeFlags.repo";

// Group revisions hash the original workbook evidence. Compute them before
// JSONB can reorder fields, so the live save validator derives the same tokens.
export async function calculateFlagQueue(
  brand: string,
  asOf: string,
  db?: Pick<PoolClient, "query">,
) {
  const flags = db
    ? await listRecipeFlags(brand, asOf, db)
    : await listRecipeFlags(brand, asOf);
  return { asOf, flags, servingGroups: recipeServingGroups(flags, asOf) };
}

export type FlagQueue = Awaited<ReturnType<typeof calculateFlagQueue>>;

export function validFlagQueue(
  value: FlagQueue | undefined,
  asOf: string,
): value is FlagQueue {
  if (
    value?.asOf !== asOf ||
    !Array.isArray(value.flags) ||
    !Array.isArray(value.servingGroups)
  )
    return false;
  const ids = new Set<string>();
  for (const flag of value.flags) {
    if (
      !flag?.id ||
      !flag.expectedRevision ||
      !Array.isArray(flag.allowedUnits) ||
      !flag.recipeSource ||
      !flag.targetSource ||
      !flag.question
    )
      return false;
    ids.add(flag.id);
  }
  return value.servingGroups.every(
    (group) =>
      group?.id &&
      group.expectedRevision &&
      Array.isArray(group.memberIds) &&
      group.memberIds.length > 1 &&
      group.memberIds.every((id) => ids.has(id)),
  );
}
