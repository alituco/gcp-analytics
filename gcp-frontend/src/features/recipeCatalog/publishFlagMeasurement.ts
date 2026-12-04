import { publishRecipe, type EditorState } from "./recipeEditorApi";
import {
  measuredDefinition,
  type FlagUnit,
  type RecipeFlag,
} from "./recipeFlagsApi";

export async function publishFlagMeasurement(
  flag: RecipeFlag,
  state: EditorState,
  value: number,
  unit: FlagUnit,
  date: string,
  identity: { current: { key: string; requestId: string } | null },
) {
  const definition = measuredDefinition(flag, state, value, unit);
  const input = {
    definition,
    effectiveDate: date,
    expectedRevision: state.revision,
    acknowledgedImpactIds: state.impact.map((recipe) => recipe.recipeId),
    ...(flag.purchasePortion
      ? {
          confirmPurchasePortion: {
            position: flag.position!,
            ingredientId: flag.purchasePortion.ingredientId,
            unit: flag.purchasePortion.unit,
            quantity: value,
          },
        }
      : flag.kind === "portion"
        ? { confirmPortionPosition: flag.position! }
        : {}),
  };
  const key = JSON.stringify(input);
  if (identity.current?.key !== key)
    identity.current = { key, requestId: crypto.randomUUID() };
  await publishRecipe(flag.recipeId, {
    ...input,
    requestId: identity.current.requestId,
  });
}
