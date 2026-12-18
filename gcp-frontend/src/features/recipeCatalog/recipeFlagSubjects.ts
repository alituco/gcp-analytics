import {
  findRecipeFlag,
  ingredientMeasurementPrompt,
  portionGroupScope,
  prepBatchExample,
} from "./recipeFlagsApi";
import type {
  FlagAnswer,
  FlagKind,
  FlagUnit,
  FlagWorkbookLine,
  RecipeFlag,
  RecipeFlagsResponse,
  ServingGroup,
} from "./recipeFlagsApi";
import {
  batchYieldHistoryNote,
  businessDate,
  dateLabel,
} from "./recipeEditorDisplay";

export type ReviewQuestion =
  | { type: "individual"; id: string; flag: RecipeFlag }
  | { type: "shared"; id: string; group: ServingGroup; members: RecipeFlag[] };

export type FlagQueueLoad = {
  key: string;
  data: RecipeFlagsResponse | null;
  error?: string;
};

// A committed save can resolve other questions or leave a partial group open.
// Only omit submitted rows while waiting for the server's actual queue.
export function flagQueueView(
  latest: FlagQueueLoad | null,
  draft: FlagQueueLoad | null,
  date: string,
  request: string,
  submitted: string[],
) {
  const pending = latest?.key !== request;
  const error = pending ? undefined : latest.error;
  const data = latest?.data?.asOf === date ? latest.data : null;
  const held = data?.canReview && draft?.data?.asOf === date ? draft : null;
  const changed = !!held && held !== latest;
  const current = held?.data ?? data;
  return {
    current:
      current && pending && submitted.length
        ? {
            ...current,
            flags: current.flags.filter((f) => !submitted.includes(f.id)),
          }
        : current,
    pending,
    error,
    changed,
    locked: pending || !!error || changed,
    panelKey: (held ?? latest)?.key,
  };
}

export type FlagSubject = {
  id: string;
  name: string;
  kind: "Ingredient" | "Prep" | "Recipe";
  questions: ReviewQuestion[];
  flags: RecipeFlag[];
};

export function flagSubjectIdentity(flag: RecipeFlag) {
  const purchase = flag.purchasePortion;
  if (purchase)
    return {
      id: "ingredient:" + purchase.ingredientId,
      name: purchase.ingredientName,
      kind: "Ingredient" as const,
    };
  const target = flag.targetSource;
  return {
    id: target.kind + ":" + target.id,
    name: target.name || flag.targetName,
    kind:
      target.kind === "ingredient"
        ? ("Ingredient" as const)
        : target.kind === "prep"
          ? ("Prep" as const)
          : ("Recipe" as const),
  };
}

export function groupFlagSubjects(
  flags: RecipeFlag[],
  servingGroups: ServingGroup[],
  scope: RecipeFlag[] = flags,
): FlagSubject[] {
  // A single recipe can point to a measurement shared by the whole brand.
  const visible = new Set(scope.map((flag) => flag.id));
  for (const group of servingGroups) {
    if (group.memberIds.some((id) => visible.has(id)))
      for (const id of group.memberIds) visible.add(id);
  }
  const subjects = new Map<string, FlagSubject>();
  for (const flag of flags) {
    if (!visible.has(flag.id)) continue;
    const identity = flagSubjectIdentity(flag);
    let subject = subjects.get(identity.id);
    if (!subject) {
      subject = { ...identity, questions: [], flags: [] };
      subjects.set(identity.id, subject);
    }
    subject.flags.push(flag);
  }
  const byMember = new Map(
    servingGroups.flatMap((group) =>
      group.memberIds.map((id) => [id, group] as const),
    ),
  );
  for (const subject of subjects.values()) {
    const grouped = new Map<string, RecipeFlag[]>();
    for (const flag of subject.flags) {
      const group = byMember.get(flag.id);
      if (group) {
        const members = grouped.get(group.id) ?? [];
        members.push(flag);
        grouped.set(group.id, members);
      }
    }
    const seen = new Set<string>();
    for (const flag of subject.flags) {
      const group = byMember.get(flag.id);
      const members = group && grouped.get(group.id);
      if (group && members && members.length > 1) {
        if (seen.has(group.id)) continue;
        seen.add(group.id);
        subject.questions.push({
          type: "shared",
          id: group.id,
          group,
          members,
        });
      } else {
        subject.questions.push({ type: "individual", id: flag.id, flag });
      }
    }
    subject.questions.sort(
      (a, b) => Number(a.type !== "shared") - Number(b.type !== "shared"),
    );
  }
  return [...subjects.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

/** Resolve both a queue URL and an older link to one of a shared question's workbook lines. */
export function findReviewQuestion(
  subjects: FlagSubject[],
  flags: RecipeFlag[],
  flagId?: string,
  subjectId?: string,
) {
  if (flagId) {
    const id = findRecipeFlag(flags, flagId)?.id ?? flagId;
    for (const subject of subjects) {
      const question = subject.questions.find(
        (q) =>
          q.id === id ||
          (q.type === "shared" && q.group.memberIds.includes(id)),
      );
      if (question) return { subject, question };
    }
  }
  const subject = subjects.find((s) => s.id === subjectId);
  const question =
    !flagId && subject?.questions.length === 1
      ? subject.questions[0]
      : undefined;
  return { subject, question };
}

export function questionRows(
  subjects: FlagSubject[],
  scope: Parameters<typeof ingredientMeasurementPrompt>[1] = {},
) {
  return subjects.flatMap((subject) =>
    subject.questions.map((question) => {
      const flags =
        question.type === "shared" ? question.members : [question.flag];
      const flag = flags[0];
      const title =
        question.type === "shared"
          ? portionReviewQuestion(
              flag,
              flag.allowedUnits[0],
              question.group,
              scope,
            )
          : (ingredientMeasurementPrompt(flag, scope)?.question ??
            portionReviewQuestion(
              flag,
              flag.allowedUnits[0],
              undefined,
              scope,
            ));
      const label =
        question.type === "shared"
          ? recipeCount(flags)
          : flag.portionGroup
            ? portionGroupScope(flag.portionGroup)
            : flag.kind === "product_measurement"
              ? flag.productName
              : flag.recipeName;
      const category = questionCategory(flag);
      const unit = flag.portionGroup?.sourceUnit ?? flag.workbookLine?.unit;
      let workbookLabel = unit;
      if (category.key === "portion" && !flag.portionGroup && unit) {
        const quantity = workbookQuantity(flag.workbookLine);
        if (
          quantity &&
          flags.every(
            (member) =>
              member.workbookLine?.unit === unit &&
              workbookQuantity(member.workbookLine) === quantity,
          )
        ) {
          workbookLabel = `${quantity} × ${unit}`;
        }
      }
      return {
        subjectId: subject.id,
        subjectName: subject.name,
        flagId: question.id,
        title,
        label,
        description: [category.label, workbookLabel]
          .filter(Boolean)
          .join(" · "),
        flags,
      };
    }),
  );
}

export function questionsBySubject(rows: ReturnType<typeof questionRows>) {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = groups.get(row.subjectId);
    if (group) group.push(row);
    else groups.set(row.subjectId, [row]);
  }
  return [...groups.values()];
}

export function questionMatches(
  row: ReturnType<typeof questionRows>[number],
  query: string,
  kind: FlagKind | "all",
) {
  if (kind !== "all" && row.flags[0].kind !== kind) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [
    row.title,
    row.subjectName,
    row.label,
    ...row.flags.flatMap((flag) => [
      flag.recipeName,
      flag.targetName,
      flag.productName,
      flag.workbookAmount,
      ...flag.relatedRecipes.map((r) => r.name),
      ...(flag.portionGroup?.members.map((m) => m.recipeName) ?? []),
    ]),
  ].some((v) => v?.toLowerCase().includes(needle));
}

export function recipeCount(members: RecipeFlag[]) {
  const count = new Set(members.map((m) => m.recipeId)).size;
  return count + (count === 1 ? " recipe" : " recipes");
}

export function workbookQuantity(row: FlagWorkbookLine | null) {
  return (
    row?.cells?.find((cell) => cell.column === "Quantity")?.displayValue ??
    row?.quantity
  );
}

export function portionReviewQuestion(
  flag: RecipeFlag,
  unit: FlagUnit = flag.allowedUnits[0],
  group?: ServingGroup,
  scope: Parameters<typeof prepBatchExample>[1] = {},
) {
  const measure = unit === "ea" ? "pieces" : unit;
  const batchExample = prepBatchExample(flag, scope);
  if (batchExample) {
    return `How many ${measure} of prepared ${flag.targetName} go into one ${batchExample.recipeName}?`;
  }
  if (group?.perWorkbookUnit)
    return `When the workbook lists 1 × “${group.perWorkbookUnit}”, how many ${measure} of ${flag.targetName} does that mean?`;
  const row = flag.workbookLine;
  const quantity = workbookQuantity(row);
  if (
    flag.kind !== "portion" ||
    flag.purchasePortion ||
    flag.portionGroup ||
    !unit ||
    !row?.unit ||
    !quantity ||
    (!group &&
      (flag.currentAmount !== flag.workbookAmount ||
        (!/\bpan\b/i.test(row.unit) &&
          !(
            flag.subRecipeId &&
            flag.recipeSource.kind === "menu" &&
            flag.allowedUnits.length === 1
          ))))
  )
    return flag.question;
  const recipe = group ? "one menu item" : flag.recipeName;
  return `The workbook lists ${quantity} × “${row.unit}”. How many ${measure} of ${flag.targetName} go into ${recipe}?`;
}

export function portionEstimate(flag: RecipeFlag) {
  if (!flag.estimate) return null;
  const [, amount, label] = /^(\d+(?:\.\d+)?) (.+)$/.exec(flag.estimate) ?? [];
  const unit = flag.allowedUnits.find((u) => u === label);
  if (
    !unit ||
    !amount ||
    !Number.isFinite(Number(amount)) ||
    Number(amount) <= 0
  )
    return null;
  return { amount, unit };
}

export type QuestionCategory = "portion" | "yield" | "unit" | "weight";

export function questionCategory(flag: RecipeFlag): {
  key: QuestionCategory;
  label: string;
} {
  if (flag.kind === "prep_yield") return { key: "yield", label: "Batch yield" };
  const source = flag.portionGroup?.sourceUnit ?? flag.workbookLine?.unit;
  const target = flag.purchasePortion?.unit ?? flag.allowedUnits[0];
  if (
    flag.kind === "product_measurement" ||
    (source === "ea" && (target === "oz" || target === "lb"))
  )
    return { key: "weight", label: "Product weight" };
  if (flag.purchasePortion || (flag.portionGroup && source !== "Batch"))
    return { key: "unit", label: "Unit conversion" };
  return { key: "portion", label: "Recipe portion" };
}

export function reviewsRecipeMeasurement(flag: RecipeFlag) {
  if (flag.kind === "prep_yield") return true;
  if (flag.kind !== "portion") return false;
  return Boolean(
    flag.portionGroup ||
    (flag.workbookLine && flag.recipeSource.workbookId === flag.recipeId),
  );
}

export function flagMeasurementSavedMessage(
  flag: RecipeFlag,
  date: string,
  today = businessDate(),
) {
  if (flag.kind === "prep_yield")
    return "Batch yield saved. " + batchYieldHistoryNote;
  if (reviewsRecipeMeasurement(flag))
    return "Measurement saved for matching workbook entries.";
  return date > today
    ? "Measurement scheduled for " + dateLabel(date)
    : "Measurement saved · Effective " + dateLabel(date);
}

export function isRecordedRecipeMeasurement(answer: FlagAnswer) {
  return (
    answer.category === "yield" ||
    answer.questionId.startsWith("prep_batch:") ||
    answer.questionId.startsWith("workbook_oz:") ||
    answer.questionId.startsWith("workbook_unit:") ||
    answer.questionId.startsWith("portion_group:") ||
    (answer.questionId.startsWith("portion:") && answer.componentId !== null)
  );
}

/** History is ordered by effective date and recording time, newest first. */
export function queueAnswers(history: FlagAnswer[], date: string) {
  const current = new Map<string, FlagAnswer>();
  const future = new Map<string, FlagAnswer>();
  for (const answer of history) {
    if (isRecordedRecipeMeasurement(answer)) {
      // The API checks the recipe and workbook line for the selected date.
      current.set(answer.id, answer);
    } else if (answer.effectiveDate <= date) {
      if (!current.has(answer.questionId))
        current.set(answer.questionId, answer);
    } else {
      const next = future.get(answer.questionId);
      if (!next || answer.effectiveDate < next.effectiveDate)
        future.set(answer.questionId, answer);
    }
  }
  return { answered: [...current.values()], scheduled: [...future.values()] };
}

export function coversQuestion(answer: FlagAnswer, flag: RecipeFlag) {
  return !reviewsRecipeMeasurement(flag) && answer.questionId === flag.id;
}

export function nextScheduledMeasurement(
  answers: FlagAnswer[],
  date: string,
  questionIds: ReadonlySet<string>,
) {
  const matching = answers.filter(
    (answer) =>
      questionIds.has(answer.questionId) ||
      answer.memberIds.some((id) => questionIds.has(id)),
  );
  return queueAnswers(matching, date).scheduled.sort((a, b) =>
    a.effectiveDate.localeCompare(b.effectiveDate),
  )[0];
}
