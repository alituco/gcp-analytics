import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useMemo, useRef, useState } from "react";
import Seo from "@/shared/layouts-components/seo/seo";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import { recipeCatalogTarget } from "./brandViewerState";
import { useCatalogDrawers } from "./CatalogDrawers";
import {
  batchYieldHistoryNote,
  businessDate,
  dateLabel,
} from "./recipeEditorDisplay";
import { RecipeFlagDetail, FlagLinkContext } from "./RecipeFlagDetail";
import { ServingGroupReview } from "./ServingGroupReview";
import {
  findRecipeFlag,
  ingredientMeasurementPrompt,
  flagsInScope,
  getRecipeFlags,
  portionGroupScope,
  type FlagAnswer,
} from "./recipeFlagsApi";
import {
  findReviewQuestion,
  flagQueueView,
  type FlagQueueLoad,
  groupFlagSubjects,
  questionRows,
  questionsBySubject,
  questionMatches,
  questionCategory,
  coversQuestion,
  isRecordedRecipeMeasurement,
  reviewsRecipeMeasurement,
  queueAnswers,
  type QuestionCategory,
} from "./recipeFlagSubjects";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeFlags.module.css";

const perPage = 25;
const param = (v: string | string[] | undefined) =>
  typeof v === "string" ? v : undefined;

function Questions({
  groups,
  query,
  activeId,
}: {
  activeId?: string;
  groups: ReturnType<typeof questionsBySubject>;
  query: Record<string, string>;
}) {
  return (
    <ul className={styles.questionList}>
      {groups.map((rows) => {
        const { subjectId, subjectName } = rows[0];
        const multiple = rows.length > 1;
        return (
          <li key={subjectId}>
            {multiple && (
              <h3 className={styles.subjectHeading}>{subjectName}</h3>
            )}
            {rows.map(({ flagId, title, label, description }) => (
              <Link
                key={flagId}
                href={recipeCatalogTarget({ ...query, subjectId, flagId })}
                className={styles.questionLink}
                aria-current={activeId === flagId ? "page" : undefined}
                aria-label={
                  multiple
                    ? [subjectName, label, description]
                        .filter(Boolean)
                        .join(", ")
                    : undefined
                }
                title={title}
                scroll={false}
                shallow
              >
                <div>
                  <strong>
                    {multiple ? label || description : subjectName}
                  </strong>
                  {(!multiple || label) && <small>{description}</small>}
                </div>
                {!multiple && label && (
                  <span className={styles.queueScope}>{label}</span>
                )}
              </Link>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

function AnswerList({
  rows,
  title,
  activeId,
  query,
}: {
  rows: FlagAnswer[];
  title: string;
  activeId?: string;
  query: Record<string, string>;
}) {
  if (!rows.length) return null;
  return (
    <>
      <p className={styles.count}>
        {title} · {rows.length}
      </p>
      <ul className={styles.questionList}>
        {rows.map((answer) => (
          <li key={answer.id}>
            <Link
              className={styles.questionLink}
              href={recipeCatalogTarget({ ...query, answerId: answer.id })}
              shallow
              scroll={false}
              aria-current={answer.id === activeId ? "page" : undefined}
            >
              <div>
                <strong>{answer.name}</strong>
                <small>{answer.answer}</small>
              </div>
              {!isRecordedRecipeMeasurement(answer) && (
                <span className={styles.queueScope}>
                  {dateLabel(answer.effectiveDate)}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function RecipeFlags({
  navigation,
}: { navigation?: React.ReactNode } = {}) {
  const router = useRouter();
  const recipeId = param(router.query.recipeId);
  const componentId = param(router.query.componentId);
  const subRecipeId = param(router.query.subRecipeId);
  const ingredientId = param(router.query.ingredientId);
  const subjectId = param(router.query.subjectId);
  const answerId = param(router.query.answerId);
  const flagId = param(router.query.flagId);
  const costStore = param(router.query.costStore);
  const effectiveDate =
    param(router.query.effectiveDate) ?? param(router.query.asOf);
  const date =
    effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)
      ? effectiveDate
      : businessDate();
  const { priceVersion, pricesSaved } = useCatalogDrawers();
  const [latest, setLatest] = useState<FlagQueueLoad | null>(null);
  const [draft, setDraft] = useState<FlagQueueLoad | null>(null);
  const [submitted, setSubmitted] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const request = `${date}:${priceVersion}:${reload}`;
  const { current, pending, error, changed, locked, panelKey } = useMemo(
    () => flagQueueView(latest, draft, date, request, submitted),
    [latest, draft, date, request, submitted],
  );
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<QuestionCategory | "all">("all");
  const [limit, setLimit] = useState(perPage);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setLimit(perPage);
    setDraft(null);
    setSubmitted([]);
    setNotice("");
  }, [date]);
  useEffect(() => {
    const controller = new AbortController();
    getRecipeFlags(date, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data.asOf !== date)
          throw new Error("The flags date has changed. Try again.");
        setSubmitted([]);
        setLatest({ key: request, data });
        if (!data.canReview) setDraft(null);
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const denied =
          e instanceof ApiError && [400, 401, 403].includes(e.status);
        setSubmitted([]);
        if (denied) setDraft(null);
        setLatest((previous) => ({
          key: request,
          data: !denied && previous?.data?.asOf === date ? previous.data : null,
          error: e instanceof Error ? e.message : "Couldn’t load recipe flags.",
        }));
      });
    return () => controller.abort();
  }, [date, request]);

  const refresh = () => {
    setDraft(null);
    setReload((n) => n + 1);
  };
  const scoped = useMemo(
    () =>
      flagsInScope(
        current?.flags ?? [],
        recipeId,
        componentId,
        subRecipeId,
        ingredientId,
      ),
    [current, recipeId, componentId, subRecipeId, ingredientId],
  );
  const subjects = useMemo(
    () =>
      groupFlagSubjects(
        current?.flags ?? [],
        current?.servingGroups ?? [],
        scoped,
      ),
    [scoped, current],
  );
  const rows = useMemo(
    () => questionRows(subjects, { recipeId, componentId, subRecipeId }),
    [subjects, recipeId, componentId, subRecipeId],
  );

  const answers = (current?.answers ?? []).filter((answer) => {
    if (kind !== "all" && answer.category !== kind) return false;
    if (ingredientId && answer.ingredientId !== ingredientId) return false;
    if (
      componentId &&
      answer.componentId !== componentId &&
      !answer.memberIds.includes(`portion:${recipeId}:${componentId}`)
    )
      return false;
    if (
      subRecipeId &&
      answer.recipeId !== subRecipeId &&
      !answer.memberIds.includes(subRecipeId)
    )
      return false;
    if (
      recipeId &&
      answer.recipeId !== recipeId &&
      !answer.memberIds.some((id) => id.startsWith(`portion:${recipeId}:`))
    )
      return false;
    return (answer.name + " " + answer.answer)
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });
  const { answered, scheduled } = queueAnswers(answers, date);
  const filtered = rows.filter(
    (row) =>
      (kind === "all" || questionCategory(row.flags[0]).key === kind) &&
      questionMatches(row, query, "all") &&
      !row.flags.every((flag) =>
        scheduled.some((answer) => coversQuestion(answer, flag)),
      ),
  );
  const filteredGroups = questionsBySubject(filtered);
  const activeAnswer = answerId
    ? answers.find((a) => a.id === answerId)
    : !filtered.length && !subjectId && !flagId
      ? scheduled[0] || answered[0]
      : undefined;
  const scopeName =
    recipeId &&
    (scoped.find((f) => f.recipeId === recipeId)?.recipeName ??
      scoped
        .flatMap((f) => f.portionGroup?.members ?? [])
        .find((m) => m.recipeId === recipeId)?.recipeName ??
      scoped.flatMap((f) => f.relatedRecipes).find((r) => r.id === recipeId)
        ?.name);
  const listQuery: Record<string, string> = {
    view: "flags",
    effectiveDate: date,
  };
  const linkContext: Record<string, string> = {
    asOf: date,
    ...(costStore ? { costStore } : {}),
  };
  Object.assign(listQuery, linkContext);
  if (recipeId) listQuery.recipeId = recipeId;
  if (componentId) listQuery.componentId = componentId;
  if (ingredientId) listQuery.ingredientId = ingredientId;
  if (subRecipeId) listQuery.subRecipeId = subRecipeId;

  const { subject, question } = findReviewQuestion(
    subjects,
    scoped,
    flagId ?? (!subjectId ? filtered[0]?.flagId : undefined),
    subjectId,
  );
  const selected = useRef(question);
  useEffect(() => {
    selected.current = question;
    setDraft(null);
  }, [question, answerId]);
  const portion =
    question?.type === "shared" ? question.members[0] : question?.flag;
  const referenceDate = activeAnswer
    ? isRecordedRecipeMeasurement(activeAnswer)
    : portion && reviewsRecipeMeasurement(portion);
  const yieldFlag =
    portion?.kind === "portion" &&
    !portion.purchasePortion &&
    portion.subRecipeId
      ? current?.flags.find((f) => f.id === `prep_yield:${portion.subRecipeId}`)
      : undefined;
  const yieldLink = yieldFlag && (
    <p className={styles.yieldNote}>
      To cost this portion, also{" "}
      <Link
        href={recipeCatalogTarget({
          ...linkContext,
          view: "flags",
          flagId: yieldFlag.id,
          effectiveDate: date,
        })}
        shallow
      >
        record the finished batch yield for {yieldFlag.targetName}
      </Link>
      .
    </p>
  );
  const detail = !!(subjectId || flagId || answerId);
  const prompt =
    question?.type === "individual"
      ? ingredientMeasurementPrompt(question.flag, { ...listQuery, flagId })
      : undefined;
  const origin =
    componentId && findRecipeFlag(scoped, `portion:${recipeId}:${componentId}`);
  const portionForLine =
    origin && rows.find((row) => row.flags.some((f) => f.id === origin.id));
  const single =
    !detail && router.query.openSingle === "1"
      ? (portionForLine && portionForLine.flagId) ||
        (rows.length === 1 ? rows[0].flagId : null)
      : null;
  useEffect(() => {
    if (!single) return;
    const { openSingle: _hint, ...rest } = router.query;
    void router.replace(
      {
        pathname: router.pathname,
        query: { ...rest, flagId: single, effectiveDate: date },
      },
      undefined,
      { shallow: true },
    );
  }, [single, router, date]);

  const clearSelection = () => {
    if (detail)
      void router.replace(recipeCatalogTarget(listQuery), undefined, {
        shallow: true,
        scroll: false,
      });
  };
  const saved = (name: string, scope: string, ids: string[]) => {
    pricesSaved();
    // A slow save must not navigate away from a different question.
    if (selected.current !== question) return;
    setDraft(null);
    setSubmitted(ids);
    const scopeLabel = scope ? ` for ${scope}` : "";
    const dateLabelSuffix = referenceDate
      ? "."
      : ` · Effective ${dateLabel(date)}`;
    setNotice(`${name} saved${scopeLabel}${dateLabelSuffix}`);
    // Once a component's question is answered, return to the remaining work.
    const next = componentId
      ? { ...linkContext, view: "flags", effectiveDate: date }
      : listQuery;
    void router.replace(recipeCatalogTarget(next), undefined, {
      shallow: true,
      scroll: false,
    });
  };

  return (
    <>
      <Seo
        title={
          detail
            ? (subject?.name ?? "Recipe measurement")
            : "MOOYAH Recipe Flags"
        }
      />
      <main className={styles.flagsShell}>
        <header className={styles.flagsHeader}>
          <div>
            <h1>Recipe flags</h1>
            {recipeId && (
              <Link
                className={styles.recipeLink}
                href={recipeCatalogTarget({ recipeId, ...linkContext })}
                shallow
              >
                ← Back to {scopeName || "recipe"}
              </Link>
            )}
          </div>
          {(activeAnswer || portion) && !referenceDate && (
            <label className={styles.field}>
              Effective date
              <input
                type="date"
                value={date}
                max={current && !current.canReview ? businessDate() : undefined}
                onChange={(e) => {
                  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) return;
                  setNotice("");
                  void router.replace(
                    {
                      pathname: router.pathname,
                      query: {
                        ...router.query,
                        effectiveDate: e.target.value,
                        asOf: e.target.value,
                      },
                    },
                    undefined,
                    { shallow: true, scroll: false },
                  );
                }}
              />
            </label>
          )}
        </header>
        {navigation}
        {notice && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        {error && (
          <div className={styles.empty} role="alert">
            <p>{error}</p>
            {current && (
              <p>Showing the previous queue. Refresh before saving.</p>
            )}
            <button
              type="button"
              onClick={() => setReload((n) => n + 1)}
              className={shared.secondaryButton}
            >
              Try again
            </button>
          </div>
        )}
        {pending && current && <p role="status">Refreshing flags…</p>}
        {changed && !pending && !error && (
          <p role="status">
            Flags changed. Copy your unsaved entry before reloading.{" "}
            <button
              type="button"
              className={shared.secondaryButton}
              onClick={() => setDraft(null)}
            >
              Discard draft and show latest flags
            </button>
          </p>
        )}
        {!current || single ? (
          !error && (
            <RecipeSkeleton variant="flags" label="Loading recipe flags" />
          )
        ) : (
          <div className={styles.workbench} data-show-detail={detail}>
            <section className={styles.list} aria-label="Recipe flags">
              <div className={styles.filters}>
                <label className={styles.search}>
                  <i className="ri-search-line" aria-hidden="true" />
                  <span className={shared.srOnly}>Search flags</span>
                  <input
                    type="search"
                    value={query}
                    placeholder="Search ingredients, preps or recipes"
                    onChange={(e) => {
                      clearSelection();
                      setQuery(e.target.value);
                      setLimit(perPage);
                    }}
                  />
                </label>
                <div className={styles.pills} aria-label="Flag type">
                  {(["all", "portion", "yield", "unit", "weight"] as const).map(
                    (k, i) => (
                      <button
                        type="button"
                        key={k}
                        aria-pressed={kind === k}
                        onClick={() => {
                          clearSelection();
                          setKind(k);
                          setLimit(perPage);
                        }}
                      >
                        {["All", "Portions", "Yields", "Units", "Weights"][i]}
                      </button>
                    ),
                  )}
                </div>
              </div>
              {recipeId && (
                <div className={styles.scope}>
                  <span>
                    {scopeName || "Selected recipe"}
                    {componentId || subRecipeId || ingredientId
                      ? " · Selected line"
                      : ""}
                  </span>
                  <Link
                    href={recipeCatalogTarget({
                      ...linkContext,
                      view: "flags",
                      effectiveDate: date,
                    })}
                    shallow
                    scroll={false}
                  >
                    Show all flags
                  </Link>
                </div>
              )}
              {!filtered.length ? (
                <div className={styles.empty}>
                  <h2>
                    {query || kind !== "all"
                      ? "No matching flags"
                      : "No open flags"}
                  </h2>
                </div>
              ) : (
                <>
                  <p className={styles.count} aria-live="polite">
                    Open questions · {filtered.length}
                  </p>
                  <Questions
                    groups={filteredGroups.slice(0, limit)}
                    query={listQuery}
                    activeId={activeAnswer ? undefined : question?.id}
                  />
                  {filteredGroups.length > limit && (
                    <div className={styles.more}>
                      <button
                        className={shared.secondaryButton}
                        onClick={() => setLimit((n) => n + perPage)}
                        type="button"
                      >
                        Show more
                      </button>
                    </div>
                  )}
                </>
              )}
              <AnswerList
                rows={scheduled}
                title="Scheduled"
                query={listQuery}
                activeId={activeAnswer?.id}
              />
              <AnswerList
                rows={answered}
                title="Answered"
                query={listQuery}
                activeId={activeAnswer?.id}
              />
            </section>

            <FlagLinkContext.Provider value={linkContext}>
              <fieldset
                key={panelKey}
                className={styles.questionPanel}
                disabled={locked}
                onChangeCapture={() => {
                  if (!locked && current.canReview) setDraft(latest);
                }}
                onSubmitCapture={(event) => {
                  if (!locked) return;
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                <Link
                  className={styles.queueBack}
                  href={recipeCatalogTarget(listQuery)}
                  shallow
                  scroll={false}
                >
                  ← All flags
                </Link>
                {!activeAnswer && !answerId && portion && (
                  <div className={styles.detailMeta}>
                    {questionCategory(portion).label} · {subject?.name}
                  </div>
                )}
                {!activeAnswer &&
                  !answerId &&
                  portion &&
                  !current.canReview && (
                    <p className={styles.context}>
                      You don’t have permission to answer flags.
                    </p>
                  )}
                {activeAnswer ? (
                  <article className={styles.detailCard}>
                    <p className={styles.detailMeta}>
                      {!referenceDate && activeAnswer.effectiveDate > date
                        ? "Scheduled measurement"
                        : "Saved measurement"}
                    </p>
                    <h2>{activeAnswer.name}</h2>
                    <p>{activeAnswer.answer}</p>
                    {activeAnswer.category === "yield" ? (
                      <p className={styles.context}>{batchYieldHistoryNote}</p>
                    ) : (
                      !referenceDate && (
                        <p className={styles.context}>
                          Effective {dateLabel(activeAnswer.effectiveDate)}
                        </p>
                      )
                    )}
                    {activeAnswer.recipeId && (
                      <Link
                        className={styles.recipeLink}
                        href={recipeCatalogTarget({
                          ...linkContext,
                          recipeId: activeAnswer.recipeId,
                          asOf: referenceDate
                            ? date
                            : activeAnswer.effectiveDate,
                        })}
                        shallow
                      >
                        View recipe
                      </Link>
                    )}
                    {activeAnswer.ingredientId && (
                      <Link
                        className={styles.recipeLink}
                        href={recipeCatalogTarget({
                          ...linkContext,
                          ingredientId: activeAnswer.ingredientId,
                          asOf: referenceDate
                            ? date
                            : activeAnswer.effectiveDate,
                        })}
                        shallow
                      >
                        View ingredient
                      </Link>
                    )}
                  </article>
                ) : answerId || !subject || (flagId && !question) ? (
                  <section className={styles.detailCard}>
                    <h2>
                      {answerId
                        ? "Measurement unavailable"
                        : "No open measurement for this date"}
                    </h2>
                  </section>
                ) : question?.type === "individual" ? (
                  <RecipeFlagDetail
                    key={[
                      question.id,
                      date,
                      question.flag.expectedRevision,
                      prompt?.question,
                    ].join("|")}
                    flag={question.flag}
                    yieldLink={yieldLink}
                    prompt={prompt}
                    date={date}
                    canReview={current.canReview && (!locked || !!draft)}
                    onRefresh={refresh}
                    onSaved={() =>
                      saved(
                        "Measurement",
                        question.flag.portionGroup
                          ? portionGroupScope(question.flag.portionGroup)
                          : question.flag.recipeName,
                        [question.flag.id],
                      )
                    }
                  />
                ) : question?.type === "shared" ? (
                  <div className={styles.detail}>
                    <ServingGroupReview
                      key={question.id + date + question.group.expectedRevision}
                      question={question}
                      date={date}
                      canReview={current.canReview && (!locked || !!draft)}
                      yieldLink={yieldLink}
                      onRefresh={refresh}
                      onSaved={(scope, ids) => saved("Portion", scope, ids)}
                    />
                  </div>
                ) : (
                  <Questions
                    groups={questionsBySubject(
                      rows.filter((r) => r.subjectId === subject.id),
                    )}
                    query={listQuery}
                  />
                )}
              </fieldset>
            </FlagLinkContext.Provider>
          </div>
        )}
      </main>
    </>
  );
}
