import {
  groupFlagSubjects,
  questionCategory,
  type ReviewQuestion,
} from "./recipeFlagSubjects";
import {
  findRecipeFlag,
  type RecipeFlag,
  type RecipeFlagsResponse,
} from "./recipeFlagsApi";

import type { RecipeReviewPointer } from "./types";

type ReviewScope = {
  recipeId: string;
  componentId?: string;
  flagId?: string;
  subRecipeId?: string;
};

export type RecipeLineScope = {
  recipeId: string;
  componentId?: string;
  subRecipeId?: string;
  ingredientId?: string;
  review?: RecipeReviewPointer;
  reviews?: RecipeReviewPointer[];
  yieldRecipeId?: string;
};

export type RecipeLineQuestion = {
  question: ReviewQuestion;
  flag: RecipeFlag;
  scope: ReviewScope;
  category: ReturnType<typeof questionCategory>;
};

function exactLine(
  flag: RecipeFlag,
  row: ReviewScope,
): ReviewScope | undefined {
  if (row.componentId) {
    const memberId = `portion:${row.recipeId}:${row.componentId}`;
    if (flag.portionGroup?.members.some((member) => member.flagId === memberId))
      return { ...row, flagId: memberId };
    if (flag.recipeId === row.recipeId && flag.componentId === row.componentId)
      return { ...row, flagId: flag.id };
  }
  if (
    row.flagId &&
    (row.flagId === flag.id ||
      flag.portionGroup?.members.some((member) => member.flagId === row.flagId))
  )
    return row;
}

function belongsToRecipe(flag: RecipeFlag, recipeId: string) {
  return (
    flag.recipeId === recipeId ||
    flag.relatedRecipes.some((recipe) => recipe.id === recipeId)
  );
}

export function recipeLineQuestions(
  data: Pick<RecipeFlagsResponse, "flags" | "servingGroups">,
  line: RecipeLineScope,
): RecipeLineQuestion[] {
  const matches = new Map<RecipeFlag, ReviewScope>();
  function add(flag: RecipeFlag, scope: ReviewScope | undefined) {
    if (scope && !matches.has(flag)) matches.set(flag, scope);
  }

  if (line.yieldRecipeId) {
    for (const flag of data.flags) {
      if (flag.kind === "prep_yield" && flag.recipeId === line.yieldRecipeId)
        add(flag, { recipeId: flag.recipeId, flagId: flag.id });
    }
  } else {
    // The priced line can point through several nested preps to the actual blocker.
    const reviews = line.reviews ?? (line.review ? [line.review] : []);
    for (const review of reviews) {
      const explicit =
        review.flagId && findRecipeFlag(data.flags, review.flagId);
      if (explicit) add(explicit, exactLine(explicit, review));
      for (const flag of data.flags) add(flag, exactLine(flag, review));
    }

    for (const flag of data.flags) {
      add(
        flag,
        exactLine(flag, {
          recipeId: line.recipeId,
          componentId: line.componentId,
          subRecipeId: line.subRecipeId,
        }),
      );
      if (
        flag.kind === "product_measurement" &&
        line.ingredientId &&
        flag.ingredientId === line.ingredientId &&
        belongsToRecipe(flag, line.recipeId)
      )
        add(flag, {
          recipeId: line.recipeId,
          componentId: line.componentId,
          flagId: flag.id,
        });
    }

    // A prep can have several independent questions; the parent's own siblings
    // never become relevant just because their workbook label is the same.
    if (line.subRecipeId) {
      const prepId = line.subRecipeId;
      for (const flag of data.flags) {
        const member = flag.portionGroup?.members.find(
          (m) => m.recipeId === prepId,
        );
        if (member) {
          add(flag, { recipeId: member.recipeId, flagId: member.flagId });
        } else if (
          (flag.recipeId === prepId &&
            (flag.kind !== "prep_yield" ||
              flag.relatedRecipes.some(
                (recipe) => recipe.id === line.recipeId,
              ))) ||
          (flag.kind !== "portion" &&
            flag.relatedRecipes.some((recipe) => recipe.id === prepId))
        ) {
          add(flag, {
            recipeId: flag.recipeId,
            componentId: flag.componentId ?? undefined,
            flagId: flag.id,
          });
        }
      }
    }
  }
  if (!matches.size) return [];

  const questionsByFlag = new Map<string, ReviewQuestion>();
  for (const subject of groupFlagSubjects(data.flags, data.servingGroups, [
    ...matches.keys(),
  ])) {
    for (const question of subject.questions) {
      const members =
        question.type === "shared" ? question.members : [question.flag];
      for (const member of members) questionsByFlag.set(member.id, question);
    }
  }
  const result = new Map<string, RecipeLineQuestion>();
  for (const [flag, scope] of matches) {
    const question = questionsByFlag.get(flag.id);
    if (question && !result.has(question.id))
      result.set(question.id, {
        question,
        flag,
        scope,
        category: questionCategory(flag),
      });
  }
  return [...result.values()];
}
