"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RecipeFlagScope } from "./RecipeFlagScope";
import { ApiError } from "@/src/lib/api/client";
import {
  getRecipeEditorState,
  savePortionGroup,
  saveProductMeasurement,
  saveServingGroup,
  type EditorState,
} from "./recipeEditorApi";
import { dateLabel } from "./recipeEditorDisplay";
import {
  getRecipeFlags,
  prepBatchExample,
  findRecipeFlag,
  type FlagUnit,
  type RecipeFlag,
  type RecipeFlagsResponse,
} from "./recipeFlagsApi";
import {
  findReviewQuestion,
  flagMeasurementSavedMessage,
  groupFlagSubjects,
  portionReviewQuestion,
  questionCategory,
  reviewsRecipeMeasurement,
} from "./recipeFlagSubjects";
import type { RecipeLineQuestion } from "./recipeLineFlags";
import { publishFlagMeasurement } from "./publishFlagMeasurement";
import {
  BatchRecipeInputs,
  RecipeLineFlagEvidence,
  type EvidenceRecipe,
} from "./RecipeLineFlagEvidence";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeLineFlagDialog.module.css";

type Props = {
  data: RecipeFlagsResponse;
  questions: RecipeLineQuestion[];
  locationId?: string | null;
  recipeId: string;
  recipeName: string;
  asOf: string;
  onSaved: (message: string) => void;
  onClose: () => void;
};

type AnswerDraft = {
  questionId: string;
  sourceQuantity: number;
  amount: string;
  unit: FlagUnit | "";
  excluded: string[];
};

function currentQuestion(
  original: RecipeLineQuestion,
  data: RecipeFlagsResponse,
): RecipeLineQuestion | null {
  const flag = findRecipeFlag(
    data.flags,
    original.scope.flagId ?? original.flag.id,
  );
  if (!flag) return null;
  const { question } = findReviewQuestion(
    groupFlagSubjects(data.flags, data.servingGroups, [flag]),
    data.flags,
    flag.id,
  );
  if (!question) return null;
  return { ...original, question, flag, category: questionCategory(flag) };
}

function memberFor({ flag, scope }: RecipeLineQuestion) {
  const members = flag.portionGroup?.members ?? [];
  if (flag.portionGroup?.sourceUnit === "Batch")
    return prepBatchExample(flag, scope);
  return (
    members.find((m) => m.flagId === scope.flagId) ??
    members.find(
      (m) =>
        m.recipeId === scope.recipeId &&
        (!scope.subRecipeId || m.viaPrep?.id === scope.subRecipeId),
    ) ??
    members[0]
  );
}

function recipeMembers(
  { flag, question }: RecipeLineQuestion,
  impact: EditorState["impact"],
): EvidenceRecipe[] {
  if (question.type === "shared")
    return question.members.map((m) => ({
      id: m.recipeId,
      key: m.id,
      name: m.recipeName,
      portion: m.workbookAmount,
      sourceQty: Number(m.workbookLine?.quantity),
      targetId: m.targetSource.id,
    }));
  if (flag.portionGroup)
    return flag.portionGroup.members.map((m) => ({
      id: m.recipeId,
      key: m.flagId,
      name: m.recipeName,
      portion: m.viaPrep?.workbookAmount ?? m.workbookAmount,
      sourceQty: m.sourceQuantity,
      targetId: flag.purchasePortion?.ingredientId ?? flag.targetSource.id,
    }));
  return [
    ...(flag.kind === "portion"
      ? [
          {
            id: flag.recipeId,
            key: flag.id,
            name: flag.recipeName,
            portion: flag.workbookAmount,
            targetId: flag.targetSource.id,
          },
        ]
      : []),
    ...[
      ...new Map(
        [
          ...flag.relatedRecipes,
          ...impact.map((r) => ({ id: r.recipeId, name: r.name })),
        ].map((r) => [r.id, r]),
      ).values(),
    ]
      .filter((r) => flag.kind !== "portion" || r.id !== flag.recipeId)
      .map((r) => ({
        ...r,
        key: r.id,
        targetId:
          flag.kind === "prep_yield" ? flag.recipeId : flag.targetSource.id,
      })),
  ];
}

function rounded(value: number) {
  return Number(value.toPrecision(10));
}

export default function RecipeLineFlagDialog({
  data,
  questions,
  recipeId,
  recipeName,
  locationId,
  asOf,
  onSaved,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [date, setDate] = useState(asOf);
  const [snapshot, setSnapshot] = useState<RecipeFlagsResponse | null>(
    data.asOf === asOf ? data : null,
  );
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const title = useId();
  const draft = useRef<AnswerDraft | null>(null);
  const fresh = useRef(snapshot);
  useEffect(() => {
    const el = dialog.current;
    const origin = document.activeElement as HTMLElement | null;
    el?.showModal();
    return () => {
      el?.close();
      if (origin?.isConnected) origin.focus();
    };
  }, []);
  useEffect(() => {
    if (!date) return;
    setError("");
    if (fresh.current?.asOf === date) {
      setSnapshot(fresh.current);
      return;
    }
    const controller = new AbortController();
    setSnapshot(null);
    getRecipeFlags(date, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          fresh.current = result;
          setSnapshot(result);
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Couldn’t load the flags.");
      });
    return () => controller.abort();
  }, [date, reload]);
  const step =
    questions[index] && snapshot && snapshot.asOf === date
      ? currentQuestion(questions[index], snapshot)
      : null;
  const questionId = step?.question.id;
  useEffect(() => {
    if (
      dialog.current?.open &&
      (questionId || snapshot?.asOf === date || error)
    ) {
      dialog.current.scrollTop = 0;
      document.getElementById(title)?.focus({ preventScroll: true });
    }
  }, [questionId, snapshot?.asOf, date, title, error]);
  const nextIndex = snapshot
    ? questions.findIndex((s, i) => i > index && currentQuestion(s, snapshot))
    : -1;
  const refresh = () => {
    draft.current = null;
    fresh.current = null;
    setSnapshot(null);
    setReload((n) => n + 1);
  };
  return createPortal(
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current && !saving) {
          const r = dialog.current!.getBoundingClientRect();
          if (
            event.clientX < r.left ||
            event.clientX > r.right ||
            event.clientY < r.top ||
            event.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <div className={styles.shell}>
        <button
          type="button"
          className={styles.close}
          disabled={saving}
          aria-label="Close flag"
          onClick={onClose}
        >
          ×
        </button>
        {step && snapshot ? (
          <Answer
            key={[date, step.question.id, step.flag.expectedRevision].join(":")}
            item={step}
            index={index}
            total={questions.length}
            data={snapshot}
            locationId={locationId}
            date={date}
            draft={draft.current}
            onDate={(newDate, currentDraft) => {
              draft.current =
                step.flag.kind === "prep_yield" ? null : currentDraft;
              setDate(newDate);
            }}
            titleId={title}
            canReview={data.canReview && snapshot.canReview}
            clickedId={recipeId}
            clickedName={recipeName}
            onSaved={() =>
              onSaved(flagMeasurementSavedMessage(step.flag, date))
            }
            onRefresh={refresh}
            setBusy={setSaving}
          />
        ) : (
          <section className={styles.section}>
            <h2 id={title} tabIndex={-1}>
              {error
                ? "Couldn’t load this flag"
                : snapshot && snapshot.asOf === date
                  ? "No open question for this date"
                  : "Review measurement"}
            </h2>
            {error ? (
              <>
                <p role="alert">{error}</p>
                <button type="button" onClick={refresh}>
                  Try again
                </button>
              </>
            ) : snapshot && snapshot.asOf === date ? (
              <>
                <label>
                  Recipe as of{" "}
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => {
                      if (e.target.value) setDate(e.target.value);
                    }}
                  />
                </label>
                {nextIndex >= 0 && (
                  <button type="button" onClick={() => setIndex(nextIndex)}>
                    Next question
                  </button>
                )}
              </>
            ) : (
              <RecipeSkeleton variant="rows" />
            )}
          </section>
        )}
      </div>
    </dialog>,
    document.body,
  );
}

function Answer({
  item,
  data,
  locationId,
  index,
  total,
  date,
  draft,
  onDate,
  titleId,
  canReview,
  clickedId,
  clickedName,
  onSaved,
  onRefresh,
  setBusy,
}: {
  data: RecipeFlagsResponse;
  locationId?: string | null;
  item: RecipeLineQuestion;
  index: number;
  total: number;
  date: string;
  draft: AnswerDraft | null;
  onDate: (date: string, draft: AnswerDraft) => void;
  titleId: string;
  canReview: boolean;
  clickedId: string;
  clickedName: string;
  onSaved: () => void;
  onRefresh: () => void;
  setBusy: (busy: boolean) => void;
}) {
  const { flag, question, category, scope } = item;
  const unitId = useId();
  const detailsId = useId();
  const group = flag.portionGroup;
  const clickedMember = memberFor(item);
  const sourceQuantity =
    clickedMember?.sourceQuantity ??
    (question.type === "shared" && question.group.perWorkbookUnit
      ? Number(flag.workbookLine?.quantity)
      : 1);
  const sourceAmount =
    clickedMember?.viaPrep?.workbookAmount ??
    clickedMember?.workbookAmount ??
    flag.workbookAmount;
  const product = flag.kind === "product_measurement";
  const individual = question.type === "individual" && !product && !group;
  const units: FlagUnit[] = flag.purchasePortion
    ? [flag.purchasePortion.unit]
    : product
      ? ["oz"]
      : flag.allowedUnits;
  const previous =
    draft?.questionId === question.id &&
    draft.sourceQuantity === sourceQuantity &&
    (!draft.unit || units.includes(draft.unit))
      ? draft
      : null;
  const [unit, setUnit] = useState<FlagUnit | "">(
    previous?.unit ??
      (units.length === 1 || group?.sourceUnit !== "Batch" ? units[0] : ""),
  );
  const [amount, setAmount] = useState(
    previous?.amount ??
      (group?.suggestedMeasurement && sourceQuantity > 0
        ? String(
            rounded(
              group.suggestedMeasurement.quantityPerUnit * sourceQuantity,
            ),
          )
        : ""),
  );
  const [editDate, setEditDate] = useState(false);
  const [tab, setTab] = useState<"recipes" | "source">("recipes");
  const [state, setState] = useState<EditorState | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [excluded, setExcluded] = useState<string[]>(
    question.type === "shared"
      ? (previous?.excluded ?? []).filter((id) =>
          question.group.memberIds.includes(id),
        )
      : [],
  );
  const lock = useRef(false);
  const identity = useRef<{ key: string; requestId: string } | null>(null);
  const evidence = recipeMembers(item, state?.impact ?? []);
  const selected = evidence.filter((r) => !excluded.includes(r.key));
  const count = new Set(selected.map((r) => r.id)).size;
  const evidenceCount = new Set(evidence.map((r) => r.id)).size;
  useEffect(() => {
    if (!individual || !canReview) return;
    const ctl = new AbortController();
    getRecipeEditorState(flag.recipeId, date, ctl.signal)
      .then((s) => {
        if (ctl.signal.aborted) return;
        if (!s.definition || s.revision !== flag.expectedRevision) {
          setStale(true);
          setError(
            "This recipe changed. Refresh to review its current measurement.",
          );
        } else setState(s);
      })
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) {
          setError(
            e instanceof Error ? e.message : "Couldn’t load this recipe.",
          );
          setStale(true);
        }
      });
    return () => ctl.abort();
  }, [individual, canReview, flag.recipeId, flag.expectedRevision, date]);
  const numeric = Number(amount);
  const valid =
    numeric > 0 && Number.isFinite(numeric) && !!unit && units.includes(unit);
  const value =
    numeric /
    (product ? (flag.productPack?.quantityFlOz ?? 1) : sourceQuantity);
  const ready =
    canReview &&
    valid &&
    Number.isFinite(value) &&
    value > 0 &&
    (!individual || !!state) &&
    (question.type !== "shared" || selected.length > 0) &&
    !stale &&
    !saving;
  const target = flag.purchasePortion?.ingredientName ?? flag.targetName;
  let prompt = portionReviewQuestion(
    flag,
    unit || units[0],
    question.type === "shared" ? question.group : undefined,
    scope,
  );
  if (group && group.sourceUnit !== "Batch" && sourceAmount) {
    prompt = `How many ${unit === "ea" ? "pieces" : unit || units[0]} of ${target} are in the workbook’s ${sourceAmount}?`;
  } else if (question.type === "shared" && sourceAmount) {
    prompt = `For ${flag.recipeName}, how many ${unit === "ea" ? "pieces" : unit || units[0]} of ${target} does ${sourceAmount} represent?`;
  }
  const isYield = flag.kind === "prep_yield";
  const sourceLabel = flag.subRecipeId ? "Batch" : "Supplier";
  const answerLabel = isYield
    ? unit === "fl oz"
      ? "Finished volume of the whole batch"
      : unit === "oz" || unit === "lb"
        ? "Finished weight of the whole batch"
        : "Finished amount for the whole batch"
    : "Your answer";
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!ready || !unit || lock.current) return;
    lock.current = true;
    setBusy(true);
    setSaving(true);
    setError("");
    try {
      if (question.type === "shared") {
        const input = {
          groupId: question.group.id,
          expectedRevision: question.group.expectedRevision,
          memberIds: selected.map((m) => m.key),
          effectiveDate: date,
          quantity: value,
          unit,
        };
        const key = JSON.stringify(input);
        if (identity.current?.key !== key)
          identity.current = { key, requestId: crypto.randomUUID() };
        await saveServingGroup({
          ...input,
          requestId: identity.current.requestId,
        });
      } else if (group) {
        await savePortionGroup({
          flagId: flag.id,
          expectedRevision: flag.expectedRevision,
          effectiveDate: date,
          quantity: value,
          ...(group.sourceUnit === "Batch" &&
          (unit === "fl oz" || unit === "oz")
            ? { unit }
            : {}),
          ...(group.mode === "workbook_unit"
            ? { workbookReview: "measurement" as const }
            : {}),
        });
      } else if (
        product &&
        flag.productId &&
        flag.ingredientId &&
        flag.purchaseUnit
      ) {
        await saveProductMeasurement({
          ingredientId: flag.ingredientId,
          productId: flag.productId,
          purchaseUnit: flag.purchaseUnit,
          effectiveDate: date,
          weightOz: value,
          expectedWeightOz: null,
        });
      } else if (individual && state) {
        await publishFlagMeasurement(flag, state, value, unit, date, identity);
      } else
        throw new Error(
          "This measurement is no longer available. Refresh the flags.",
        );
      onSaved();
    } catch (e: unknown) {
      setError(
        e instanceof Error ? e.message : "Couldn’t save the measurement.",
      );
      if (e instanceof ApiError && (e.status === 409 || e.status === 403))
        setStale(true);
    } finally {
      lock.current = false;
      setBusy(false);
      setSaving(false);
    }
  }
  const currentUrl = new URLSearchParams({
    brand: "mooyah",
    view: "flags",
    flagId: scope.flagId ?? flag.id,
    effectiveDate: date,
  });
  return (
    <>
      <header className={styles.head}>
        <div className={styles.kicker}>
          {category.label} · {target}
          {total > 1 && (
            <span>
              Step {index + 1} of {total}
            </span>
          )}
        </div>
        <h2 id={titleId} tabIndex={-1}>
          {prompt}
        </h2>
      </header>
      {isYield && (
        <section className={styles.section} aria-label="Prep recipe">
          <BatchRecipeInputs
            id={flag.recipeId}
            date={date}
            locationId={locationId}
          />
        </section>
      )}
      <section className={styles.section}>
        <h3>{answerLabel}</h3>
        {canReview ? (
          <form onSubmit={submit}>
            <div className={styles.answer}>
              <input
                aria-label={answerLabel}
                aria-describedby={units.length === 1 ? unitId : titleId}
                type="number"
                placeholder="Amount"
                min="0"
                step="any"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={saving}
              />
              {units.length > 1 ? (
                <select
                  value={unit}
                  aria-label="Measurement unit"
                  disabled={saving}
                  onChange={(e) => {
                    if (unit) setAmount("");
                    setUnit(e.target.value as FlagUnit);
                  }}
                >
                  {!unit && <option value="">Choose unit</option>}
                  {units.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              ) : (
                <b id={unitId}>{unit === "ea" ? "each" : unit}</b>
              )}
              <button className={styles.save} disabled={!ready}>
                {saving
                  ? "Saving…"
                  : count > 1
                    ? `Save for ${count} recipes`
                    : "Save measurement"}
              </button>
            </div>
            <div className={styles.meta}>
              {reviewsRecipeMeasurement(flag) ? "Recipe as of" : "Starts"}{" "}
              {editDate ? (
                <input
                  aria-label={
                    reviewsRecipeMeasurement(flag)
                      ? "Recipe as of"
                      : "Effective date"
                  }
                  type="date"
                  value={date}
                  disabled={saving}
                  onChange={(e) => {
                    if (e.target.value)
                      onDate(e.target.value, {
                        questionId: question.id,
                        sourceQuantity,
                        amount,
                        unit,
                        excluded,
                      });
                  }}
                />
              ) : (
                <>
                  {dateLabel(date)} ·{" "}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setEditDate(true)}
                  >
                    Change date
                  </button>
                </>
              )}
            </div>
          </form>
        ) : (
          <p>Only platform admins can enter measurements.</p>
        )}
        <RecipeFlagScope data={data} item={item} selectedCount={count} />
        {error && (
          <div role="alert" className={styles.error}>
            {error}{" "}
            {stale && (
              <button type="button" onClick={onRefresh}>
                Refresh
              </button>
            )}
          </div>
        )}
      </section>
      {!isYield && (
        <div
          className={styles.tabs}
          role="group"
          aria-label="Measurement details"
        >
          {(["recipes", "source"] as const).map((t) => (
            <button
              type="button"
              aria-pressed={tab === t}
              aria-controls={detailsId}
              onClick={() => setTab(t)}
              key={t}
            >
              {t === "recipes" ? `Recipes · ${evidenceCount}` : sourceLabel}
            </button>
          ))}
        </div>
      )}
      <section id={detailsId} className={styles.evidence}>
        {isYield && <h3>Recipes · {evidenceCount}</h3>}
        <RecipeLineFlagEvidence
          tab={tab}
          flag={flag}
          evidence={evidence}
          servingGroup={question.type === "shared" ? question.group : undefined}
          canExclude={
            canReview && question.type === "shared" && evidence.length > 1
          }
          excluded={excluded}
          disabled={saving}
          onToggle={(key) =>
            setExcluded((old) =>
              old.includes(key)
                ? old.filter((id) => id !== key)
                : [...old, key],
            )
          }
          clickedId={clickedId}
          clickedName={clickedName}
          locationId={locationId}
          date={date}
          value={valid ? value : null}
          unit={unit || units[0]}
          scale={
            !!group ||
            (question.type === "shared" && !!question.group.perWorkbookUnit)
          }
        />
      </section>
      <footer className={styles.foot}>
        <a
          href={`/app/analytics/reciprofity-recipes?${currentUrl}`}
          target="_blank"
          rel="noreferrer"
        >
          Open on Flags page ↗
        </a>
      </footer>
    </>
  );
}
