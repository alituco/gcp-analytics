import Link from "next/link";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import { costAmount } from "./catalogDisplay";
import { ApiError } from "@/src/lib/api/client";
import {
  getRecipeEditorOptions,
  getRecipeEditorState,
  previewRecipe,
  publishRecipe,
  saveProductMeasurement,
  type EditorOptions,
  type EditorState,
  type ProductMeasurementOption,
  type RecipeCostPreview,
  type RecipeDefinition,
  type RecipeLine,
} from "./recipeEditorApi";
import {
  batchYieldField,
  batchYieldHistoryNote,
  businessDate,
  dateLabel,
  describeChange,
  editablePortionUnit,
  fluidOunces,
  formatQuantity,
  hasEnteredPortion,
  isBatchYieldOnlyChange,
  lineForChoice,
  lineName,
  mergeReviewedLines,
  type DraftLine,
  measuredWeight,
  purchasePortion,
  workbookVolumeSuggestion,
  type ComponentChoice,
} from "./recipeEditorDisplay";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeEditor.module.css";
import RecipeLineFlagDialog from "./RecipeLineFlagDialog";
import { recipeLineQuestions, type RecipeLineScope } from "./recipeLineFlags";
import { getRecipeFlags, type RecipeFlagsResponse } from "./recipeFlagsApi";
import { InlineProductMeasurement } from "./VolumeMeasurement";
import { PrepYieldDialog, type YieldTarget } from "./PrepYieldDialog";
import { recipeWeight } from "./recipeVolume";
import { recipeCatalogTarget } from "./brandViewerState";

type EditorMode = "create" | "edit" | "duplicate";
const amount = (value: number | null) =>
  costAmount(value === null ? null : String(value));
const blank: RecipeDefinition = {
  name: "",
  kind: "menu",
  batchYieldOz: null,
  lines: [],
};
const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";

function EditorLineReview({
  target,
  date,
  title,
  onSaved,
  onClose,
}: {
  target: RecipeLineScope;
  date: string;
  title: string;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<RecipeFlagsResponse | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const waitDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void getRecipeFlags(date, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err));
      });
    return () => controller.abort();
  }, [date, retry]);

  const questions = useMemo(
    () => (data ? recipeLineQuestions(data, target) : []),
    [data, target],
  );
  const ready = !!data && questions.length > 0;
  useEffect(() => {
    const dialog = waitDialog.current;
    if (!dialog || ready) return;
    dialog.showModal();
    return () => dialog.close();
  }, [ready]);

  if (data && ready)
    return (
      <RecipeLineFlagDialog
        data={data}
        questions={questions}
        recipeId={target.recipeId}
        recipeName={title}
        asOf={date}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  return (
    <dialog
      ref={waitDialog}
      className={styles.measurementDialog}
      aria-label="Review measurement"
      onCancel={onClose}
    >
      <h2>Review measurement</h2>
      {error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <p>This line has no open measurement flags for this date.</p>
      ) : (
        <RecipeSkeleton variant="line" />
      )}
      {error && (
        <button
          type="button"
          className={shared.secondaryButton}
          onClick={() => setRetry((n) => n + 1)}
        >
          Retry
        </button>
      )}
      <button
        type="button"
        className={shared.secondaryButton}
        onClick={onClose}
      >
        Close
      </button>
    </dialog>
  );
}

function ChooseComponent({
  options,
  date,
  priceCache,
  current,
  ingredientsOnly = false,
  onChoose,
  onCancel,
}: {
  options: ComponentChoice[];
  date: string;
  priceCache: Map<string, number | null>;
  current?: string;
  ingredientsOnly?: boolean;
  onChoose: (option: ComponentChoice) => void;
  onCancel: () => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(8);
  const [, setPriceRevision] = useState(0);
  const filtered = useMemo(
    () =>
      options.filter(
        (option) =>
          (!ingredientsOnly || option.type === "ingredient") &&
          (ingredientsOnly || option.id !== current) &&
          option.name
            .toLocaleLowerCase()
            .includes(search.trim().toLocaleLowerCase()),
      ),
    [options, current, search, ingredientsOnly],
  );
  const groups = useMemo(
    () =>
      (["prep", "ingredient"] as const).map((type) => {
        const matches = filtered.filter((option) => option.type === type);
        return {
          type,
          visible: matches.slice(0, limit),
          hasMore: matches.length > limit,
        };
      }),
    [filtered, limit],
  );
  const [failedPriceGroup, setFailedPriceGroup] = useState<
    typeof groups | null
  >(null);
  useEffect(() => {
    if (ingredientsOnly) return;
    const missing = groups.flatMap((group) =>
      group.visible.filter((option) => !priceCache.has(option.id)),
    );
    if (!missing.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const lines = missing.map((option) => ({
        ...lineForChoice(option),
        quantity: 1,
        unit: option.portionUnit ?? "lb",
      }));
      void previewRecipe(
        {
          effectiveDate: date,
          definition: { ...blank, name: "Component prices", lines },
        },
        controller.signal,
      )
        .then((result) => {
          if (controller.signal.aborted) return;
          const costs = new Map(
            result.lines.map((line) => [line.componentId, line.cost]),
          );
          missing.forEach((option, i) =>
            priceCache.set(
              option.id,
              costs.get("preview-line-" + (i + 1)) ?? null,
            ),
          );
          setPriceRevision((revision) => revision + 1);
        })
        .catch(() => {
          if (!controller.signal.aborted) setFailedPriceGroup(groups);
        });
    }, 280);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [groups, priceCache, date, ingredientsOnly]);
  return (
    <div className={ingredientsOnly ? styles.ingredientSearch : styles.chooser}>
      <label className={styles.label}>
        {ingredientsOnly ? (
          <i aria-hidden="true" className="ri-search-line" />
        ) : (
          "Find an ingredient or prep"
        )}
        <input
          autoFocus
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(8);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (filtered.length === 1) onChoose(filtered[0]);
            }
          }}
          aria-label={ingredientsOnly ? "Search ingredients" : undefined}
          placeholder={
            ingredientsOnly ? "Search ingredients…" : "Search by name"
          }
        />
      </label>
      <div className={styles.optionList}>
        {groups.map(({ type, visible }) => {
          if (!visible.length) return null;
          return (
            <div key={type}>
              {!ingredientsOnly && (
                <h3>{type === "prep" ? "Prep recipes" : "Ingredients"}</h3>
              )}
              {visible.map((option) => {
                const price = priceCache.get(option.id);
                const priceLoading =
                  price === undefined && failedPriceGroup !== groups;
                const unit =
                  option.portionUnit === "ea"
                    ? "each"
                    : option.portionUnit || "lb";
                return (
                  <button
                    type="button"
                    key={option.id}
                    aria-pressed={
                      ingredientsOnly ? option.id === current : undefined
                    }
                    onClick={() => onChoose(option)}
                  >
                    <i
                      aria-hidden="true"
                      className={
                        type === "prep" ? "ri-stack-line" : "ri-leaf-line"
                      }
                    />
                    <span>{option.name}</span>
                    {ingredientsOnly && option.id === current && (
                      <i aria-hidden="true" className="ri-check-line" />
                    )}
                    {!ingredientsOnly && (
                      <small
                        className={
                          priceLoading ? styles.optionPricePending : undefined
                        }
                      >
                        {priceLoading ? (
                          <RecipeSkeleton variant="line" />
                        ) : price == null ? (
                          "Price unavailable"
                        ) : (
                          amount(price) + " / " + unit
                        )}
                      </small>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
        {groups.some((group) => group.hasMore) && (
          <button
            type="button"
            onClick={() => setLimit((previous) => previous + 8)}
          >
            Show more results
          </button>
        )}
        {!filtered.length && <p>No matches.</p>}
      </div>
      <button
        type="button"
        className={shared.secondaryButton}
        onClick={onCancel}
      >
        {ingredientsOnly ? "Close search" : "Cancel selection"}
      </button>
    </div>
  );
}

function RecipeHistory({
  history,
  names,
}: {
  history: EditorState["history"];
  names: Map<string, string>;
}) {
  return (
    <details className={styles.card}>
      <summary>Change history</summary>
      {!history.length ? (
        <p className={styles.muted}>No edits recorded.</p>
      ) : (
        <ol className={styles.history}>
          {history.map((entry, i) => (
            <li key={entry.recordedAt + i}>
              <strong>
                {isBatchYieldOnlyChange(
                  entry.previousDefinition,
                  entry.definition,
                )
                  ? "Batch yield updated"
                  : "Effective " + dateLabel(entry.effectiveDate)}
              </strong>
              <small>
                {entry.actorEmail} · Saved{" "}
                {new Date(entry.recordedAt).toLocaleString()}
              </small>
              <ul>
                {describeChange(entry, names).map((change, index) => (
                  <li key={index}>{change}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

function ProductMeasurementDialog({
  options,
  names,
  date,
  onCancel,
  onRefresh,
}: {
  options: ProductMeasurementOption[];
  names: ReadonlyMap<string, string>;
  date: string;
  onCancel: () => void;
  onRefresh: (notice: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState(options.length === 1 ? "0" : "");
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const selected = selection === "" ? undefined : options[Number(selection)];
  const weightOz = measuredWeight(input);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !selected ||
      weightOz === null ||
      weightOz === selected.weightOz ||
      savingRef.current
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    const { ingredientId, productId, productName, purchaseUnit } = selected;
    try {
      await saveProductMeasurement({
        ingredientId,
        productId,
        purchaseUnit,
        weightOz,
        effectiveDate: date,
        expectedWeightOz: selected.weightOz,
      });
      onRefresh(
        `Saved ${weightOz} oz per ${purchasePortion(purchaseUnit)} for ${productName}, effective ${dateLabel(date)}.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onRefresh(
          "The product measurement changed. Review the refreshed measurement before saving again.",
        );
      } else {
        setError(message(err));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className={styles.measurementDialog}
      aria-labelledby="measurement-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!savingRef.current) onCancel();
      }}
    >
      <form onSubmit={save}>
        <h2 id="measurement-title">Measured product weight</h2>
        <fieldset className={styles.fields} disabled={saving}>
          {options.length > 1 && (
            <label className={styles.label}>
              Ingredient and supplier product
              <select
                value={selection}
                required
                onChange={(event) => {
                  setSelection(event.target.value);
                  setInput("");
                  setError("");
                }}
              >
                <option value="">Choose a product</option>
                {options.map((option, index) => (
                  <option key={index} value={index}>
                    {names.get(option.ingredientId) ?? "Ingredient"} ·{" "}
                    {option.productName} ·{" "}
                    {purchasePortion(option.purchaseUnit)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selected && (
            <>
              <div className={styles.measurementProduct}>
                <strong>{selected.productName}</strong>
                <span>{names.get(selected.ingredientId) ?? "Ingredient"}</span>
              </div>
              <label className={styles.label}>
                Measured weight of {purchasePortion(selected.purchaseUnit)} (oz
                by weight)
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  required
                  value={input}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setError("");
                  }}
                />
              </label>
              <p className={styles.muted}>
                {selected.weightOz === null
                  ? "No measurement recorded for this date."
                  : `Current measurement on this date is ${selected.weightOz} oz per ${purchasePortion(selected.purchaseUnit)}.`}
              </p>
            </>
          )}
          <p className={styles.measurementImpact}>
            Effective <strong>{dateLabel(date)}</strong> (Central time). Saving
            applies this weight across all MOOYAH recipes and stores that use
            this ingredient and product, even if you discard the recipe draft.
          </p>
          {error && (
            <p className={styles.notice} role="alert">
              {error}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="submit"
              className={shared.primaryButton}
              disabled={
                !selected || weightOz === null || weightOz === selected.weightOz
              }
            >
              {saving ? "Saving…" : "Save measurement"}
            </button>
            <button
              type="button"
              className={shared.secondaryButton}
              onClick={onCancel}
            >
              Cancel
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}

export function RecipeEditor({
  mode,
  sourceId,
  initialDate,
  initialPosition,
  onBack,
  onForbidden,
  onSaved,
  onMeasurementChanged,
}: {
  mode: EditorMode;
  sourceId: string | null;
  initialDate?: string;
  initialPosition?: number;
  onBack: () => void;
  onForbidden: () => void;
  onSaved: (
    recipeId: string,
    effectiveDate: string,
    yieldOnly: boolean,
  ) => void;
  onMeasurementChanged: () => void;
}) {
  const [date, setDate] = useState(initialDate || businessDate);
  const [options, setOptions] = useState<EditorOptions | null>(null);
  const [state, setState] = useState<EditorState | null>(null);
  const [draft, setDraft] = useState<RecipeDefinition>(blank);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const nextKey = useRef(0);
  const [selectedYieldUnit, setYieldUnit] = useState("oz");
  const [picker, setPicker] = useState<number | "add" | "alternative" | null>(
    null,
  );
  const [ack, setAck] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [pricedDraft, setPreview] = useState<{
    definition: RecipeDefinition;
    effectiveDate: string;
    cost: RecipeCostPreview;
  } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewRetry, setPreviewRetry] = useState(0);
  const pickerPrices = useMemo(
    () => new Map<string, number | null>(),
    [date, previewRetry],
  );
  const [measurementOptions, setMeasurementOptions] = useState<
    ProductMeasurementOption[] | null
  >(null);
  const [measurementNotice, setMeasurementNotice] = useState("");
  const [yieldTarget, setYieldTarget] = useState<YieldTarget | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{
    scope: RecipeLineScope;
    name: string;
  } | null>(null);
  const reviewedDraft = useRef<{
    definition: RecipeDefinition;
    lines: DraftLine[];
  } | null>(null);
  const lastSave = useRef<{ key: string; id: string } | null>(null);
  const savingRef = useRef(false);
  const initialized = useRef(false);
  const focusedLine = useRef<HTMLInputElement>(null);
  const focusedPosition = useRef<number>();
  const editedAtDate = useRef<{
    date: string;
    definition: RecipeDefinition | null;
  } | null>(null);
  const restoredDate = useRef<string | null>(null);

  useEffect(() => {
    if (restoredDate.current === date) {
      restoredDate.current = null;
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    setSaveError("");
    setConflict(false);
    setAck(false);
    setPicker(null);
    const getState = sourceId
      ? getRecipeEditorState(sourceId, date, controller.signal)
      : Promise.resolve(null);
    void Promise.all([
      getRecipeEditorOptions(date, controller.signal),
      getState,
    ])
      .then(([opts, record]) => {
        if (controller.signal.aborted) return;
        const reviewed = reviewedDraft.current;
        reviewedDraft.current = null;
        if (reviewed && record?.definition) {
          setOptions(opts);
          const merged = mergeReviewedLines(
            reviewed.definition,
            record.definition,
            reviewed.lines,
          );
          if (merged) {
            setState(record);
            setLines(merged);
          } else {
            setSaveError(
              "This recipe changed during measurement review. Reload the current version before saving.",
            );
            setConflict(true);
          }
          return;
        }
        const previous = editedAtDate.current;
        const keepEdits =
          previous &&
          record &&
          JSON.stringify(previous.definition) ===
            JSON.stringify(record.definition);
        if (
          previous &&
          record &&
          !keepEdits &&
          !window.confirm(
            "A different recipe version applies on this date. Load it and discard your unsaved edits?",
          )
        ) {
          editedAtDate.current = null;
          restoredDate.current = previous.date;
          setDate(previous.date);
          return;
        }
        editedAtDate.current = null;
        setOptions(opts);
        setState(record);
        if (!keepEdits && (record || !initialized.current)) {
          const source = record?.definition ?? blank;
          setDraft({
            ...source,
            name: mode === "duplicate" ? source.name + " (copy)" : source.name,
          });
          setLines(
            source.lines.map((line) => ({
              ...line,
              original: line,
              key: nextKey.current++,
            })),
          );
          setDirty(false);
          setYieldUnit(source.batchYieldFlOz != null ? "fl oz" : "oz");
          initialized.current = true;
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 403) onForbidden();
        else setLoadError(message(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [date, mode, refresh, sourceId, onForbidden]);

  useEffect(() => {
    if (
      !loading &&
      initialPosition &&
      focusedPosition.current !== initialPosition &&
      focusedLine.current
    ) {
      focusedLine.current.focus({ preventScroll: true });
      focusedLine.current.scrollIntoView({ block: "center" });
      focusedPosition.current = initialPosition;
    }
  }, [loading, initialPosition]);

  const choices = useMemo<ComponentChoice[]>(
    () =>
      [
        ...(options?.ingredients ?? []).map((option) => ({
          ...option,
          type: "ingredient" as const,
        })),
        ...(options?.preps ?? []).map((option) => ({
          ...option,
          type: "prep" as const,
        })),
      ].sort((a, b) => a.name.localeCompare(b.name)),
    [options],
  );
  const names = useMemo(
    () => new Map(choices.map((option) => [option.id, option.name])),
    [choices],
  );
  const choicesById = useMemo(
    () => new Map(choices.map((option) => [option.id, option])),
    [choices],
  );
  const importedAmounts = useMemo(
    () =>
      new Map(
        state?.importedAmounts?.map((portion) => [
          portion.sourceComponentId,
          portion,
        ]),
      ),
    [state],
  );
  const unitForLine = useCallback(
    (line: DraftLine) => {
      if (
        line.sourceComponentId &&
        importedAmounts.get(line.sourceComponentId)?.bagWeightOz &&
        editablePortionUnit(line.unit, "ea")
      )
        return "ea";
      const choice = choicesById.get(
        line.ingredientId ?? line.subRecipeId ?? "",
      );
      if (choice?.portionUnit) return choice.portionUnit;
      if (choice?.type === "prep" && choice.batchWeightOz) return null;
      return line.original?.unit === "fl oz" ? "fl oz" : null;
    },
    [choicesById, importedAmounts],
  );
  const allowed = useMemo(
    () =>
      choices.filter(
        (option) =>
          mode !== "edit" || option.type !== "prep" || option.id !== sourceId,
      ),
    [choices, mode, sourceId],
  );
  const definition = useMemo<RecipeDefinition>(
    () => ({
      name: draft.name.trim(),
      kind: draft.kind,
      alternativeIngredientId:
        draft.kind === "prep" ? (draft.alternativeIngredientId ?? null) : null,
      batchYieldOz: draft.kind === "prep" ? draft.batchYieldOz : null,
      batchYieldFlOz:
        draft.kind === "prep" ? (draft.batchYieldFlOz ?? null) : null,
      lines: lines.map(({ key, original, targetName, ...line }) => line),
    }),
    [draft, lines],
  );
  const duplicateFromRecipeId =
    mode === "duplicate" && sourceId ? sourceId : undefined;
  const editId = mode === "edit" ? sourceId : null;
  const yieldOnly =
    mode === "edit" && isBatchYieldOnlyChange(state?.definition, definition);
  const preview =
    pricedDraft?.definition === definition && pricedDraft.effectiveDate === date
      ? pricedDraft.cost
      : null;
  const readyKeys = useMemo(
    () =>
      lines
        .filter(
          (line) =>
            line.quantity !== null &&
            Number.isFinite(line.quantity) &&
            line.quantity > 0 &&
            hasEnteredPortion(line, unitForLine(line), line.original),
        )
        .map((line) => line.key),
    [lines, unitForLine],
  );
  const missingAmounts = lines.length - readyKeys.length;
  const portionsReady = missingAmounts === 0;
  const previewDefinition = useMemo(
    () => ({
      ...definition,
      name: definition.name || "Untitled recipe",
      lines: definition.lines.filter((_, i) =>
        readyKeys.includes(lines[i].key),
      ),
    }),
    [definition, lines, readyKeys],
  );
  const canPreview =
    !loading &&
    !loadError &&
    readyKeys.length > 0 &&
    (definition.batchYieldOz === null || definition.batchYieldOz > 0) &&
    (definition.batchYieldFlOz == null || definition.batchYieldFlOz > 0);
  const pricing = canPreview && !preview && !previewError;

  useEffect(() => {
    setPreview(null);
    setPreviewError("");
    if (!canPreview) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void previewRecipe(
        {
          definition: previewDefinition,
          effectiveDate: date,
          recipeId: editId ?? undefined,
          duplicateFromRecipeId,
        },
        controller.signal,
      )
        .then((result) => {
          if (!controller.signal.aborted)
            setPreview({ definition, effectiveDate: date, cost: result });
        })
        .catch((err) => {
          if (!controller.signal.aborted) setPreviewError(message(err));
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    canPreview,
    date,
    definition,
    previewDefinition,
    duplicateFromRecipeId,
    editId,
    previewRetry,
  ]);

  const refreshMeasurement = (notice: string) => {
    setMeasurementOptions(null);
    setYieldTarget(null);
    setMeasurementNotice(notice);
    setPreview(null);
    setPreviewRetry((n) => n + 1);
    onMeasurementChanged();
  };
  const edit = () => {
    setDirty(true);
    setSaveError("");
  };
  const updateLine = (key: number, patch: Partial<RecipeLine>) => {
    edit();
    setLines((prev) =>
      prev.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  };
  const choose = (option: ComponentChoice) => {
    const line = lineForChoice(option);
    edit();
    if (picker === "add") {
      const created = { ...line, key: nextKey.current++ };
      setLines((prev) => [...prev, created]);
    } else {
      setLines((prev) =>
        prev.map((row) =>
          row.key === picker ? { ...line, key: row.key } : row,
        ),
      );
    }
    setPicker(null);
  };
  const impact = mode === "edit" ? (state?.impact ?? []) : [];
  const sourcePrep = options?.preps.find((p) => p.id === sourceId);
  const {
    unit: yieldUnit,
    fixedUnit: fixedYieldUnit,
    quantity: enteredYield,
  } = batchYieldField(sourcePrep, selectedYieldUnit, draft);
  const volumeOutput = yieldUnit === "fl oz";
  const sourceVolume =
    !state?.definition?.batchYieldFlOz && sourcePrep?.batchVolumeFlOz != null
      ? sourcePrep.batchVolumeFlOz
      : null;
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      savingRef.current ||
      conflict ||
      loading ||
      loadError ||
      (impact.length && !ack)
    )
      return;
    if (!definition.name || !lines.length || !portionsReady) {
      const missing = lines.find((line) => !readyKeys.includes(line.key));
      if (missing)
        document.getElementById("recipe-portion-" + missing.key)?.focus();
      setSaveError(
        "Enter a name and a positive amount for every ingredient and prep.",
      );
      return;
    }
    if (
      draft.kind === "prep" &&
      enteredYield != null &&
      (!Number.isFinite(enteredYield) || enteredYield <= 0)
    ) {
      setSaveError("Enter a positive batch yield or leave it blank.");
      document.getElementById("finished-yield")?.focus();
      return;
    }
    const body = {
      effectiveDate: date,
      definition,
      expectedRevision: mode === "edit" ? (state?.revision ?? null) : null,
      acknowledgedImpactIds: impact.map((recipe) => recipe.recipeId),
      duplicateFromRecipeId,
    };
    const key = JSON.stringify(body);
    if (lastSave.current?.key !== key)
      lastSave.current = { key, id: crypto.randomUUID() };
    setSaving(true);
    savingRef.current = true;
    setSaveError("");
    try {
      const saved = await publishRecipe(editId, {
        ...body,
        requestId: lastSave.current.id,
      });
      onSaved(saved.recipeId, date, yieldOnly);
    } catch (err) {
      setSaveError(message(err));
      if (err instanceof ApiError && err.status === 409) setConflict(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const leave = () => {
    if (!dirty || window.confirm("Discard your unsaved recipe changes?"))
      onBack();
  };
  const changeDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value === date) return;
    editedAtDate.current =
      dirty && state ? { date, definition: state.definition } : null;
    setMeasurementNotice("");
    setDate(value);
  };
  const title =
    mode === "edit"
      ? "Edit recipe"
      : mode === "duplicate"
        ? "Duplicate recipe"
        : "New recipe";
  return (
    <main className={styles.editor}>
      <button
        type="button"
        disabled={saving}
        className={shared.backButton}
        onClick={leave}
      >
        <i className="ri-arrow-left-line" aria-hidden="true" />
        {sourceId ? "Back to recipe" : "Recipe list"}
      </button>
      <header className={shared.pageHeader}>
        <div>
          <h1>{title}</h1>
          <p>MOOYAH · Prices from all stores</p>
        </div>
        {loadError && (
          <label className={styles.label}>
            Starts on (Central time)
            <input
              type="date"
              required
              value={date}
              disabled={saving || loading}
              onChange={(e) => changeDate(e.target.value)}
            />
            <small className={styles.muted}>
              {mode === "edit"
                ? "Ingredient changes start on this date."
                : "Costs use this version from this date."}
            </small>
          </label>
        )}
      </header>
      {reviewTarget && (
        <EditorLineReview
          target={reviewTarget.scope}
          title={reviewTarget.name}
          date={date}
          onClose={() => setReviewTarget(null)}
          onSaved={(message) => {
            setReviewTarget(null);
            if (mode === "edit") {
              if (dirty && state?.definition)
                reviewedDraft.current = { definition: state.definition, lines };
              setRefresh((n) => n + 1);
            }
            refreshMeasurement(message);
          }}
        />
      )}
      {yieldTarget && (
        <PrepYieldDialog
          prep={yieldTarget}
          date={date}
          onClose={() => setYieldTarget(null)}
          onRefresh={refreshMeasurement}
        />
      )}
      {measurementOptions && (
        <ProductMeasurementDialog
          options={measurementOptions}
          names={names}
          date={date}
          onCancel={() => setMeasurementOptions(null)}
          onRefresh={refreshMeasurement}
        />
      )}
      {loadError ? (
        <div role="alert" className={styles.notice}>
          {loadError}{" "}
          <button
            type="button"
            className={shared.secondaryButton}
            onClick={() => setRefresh((n) => n + 1)}
          >
            Try again
          </button>
        </div>
      ) : loading ? (
        <RecipeSkeleton variant="form" label="Loading recipe editor" />
      ) : (
        <form onSubmit={save} noValidate>
          <fieldset className={styles.fields} disabled={saving}>
            <div className={styles.editorGrid}>
              <div className={styles.mainColumn}>
                <section className={styles.card}>
                  <h2>Basics</h2>
                  <div className={styles.metadata}>
                    <label className={styles.label}>
                      Recipe name
                      <input
                        required
                        placeholder="e.g. Jalapeño Queso Burger"
                        maxLength={300}
                        value={draft.name}
                        onChange={(e) => {
                          edit();
                          setDraft({ ...draft, name: e.target.value });
                        }}
                      />
                    </label>
                    <div>
                      <span className={styles.label} id="editor-type">
                        Type
                      </span>
                      {mode === "edit" ? (
                        <span className={styles.fixedType}>
                          {draft.kind === "prep"
                            ? "Prep recipe"
                            : draft.kind === "recipe"
                              ? "Recipe"
                              : "Menu item"}
                        </span>
                      ) : (
                        <div
                          className={styles.typeSwitch}
                          role="group"
                          aria-labelledby="editor-type"
                        >
                          {(draft.kind === "recipe"
                            ? (["menu", "prep", "recipe"] as const)
                            : (["menu", "prep"] as const)
                          ).map((kind) => (
                            <button
                              key={kind}
                              type="button"
                              aria-pressed={draft.kind === kind}
                              onClick={() => {
                                edit();
                                setDraft({ ...draft, kind });
                              }}
                            >
                              {kind === "prep"
                                ? "Prep recipe"
                                : kind === "recipe"
                                  ? "Recipe"
                                  : "Menu item"}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {draft.kind === "prep" && (
                      <div>
                        <label
                          className={styles.label}
                          htmlFor="finished-yield"
                        >
                          Finished batch yield
                        </label>
                        <div className={styles.quantity}>
                          <input
                            id="finished-yield"
                            type="number"
                            step="any"
                            min="0"
                            value={enteredYield ?? ""}
                            placeholder={
                              volumeOutput && sourceVolume != null
                                ? String(sourceVolume)
                                : undefined
                            }
                            onChange={(e) => {
                              edit();
                              const amount =
                                e.target.value === ""
                                  ? null
                                  : Number(e.target.value);
                              setDraft({
                                ...draft,
                                batchYieldFlOz: volumeOutput ? amount : null,
                                batchYieldOz:
                                  volumeOutput || amount == null
                                    ? null
                                    : amount * (yieldUnit === "lb" ? 16 : 1),
                              });
                            }}
                          />
                          {fixedYieldUnit ? (
                            <span>{fixedYieldUnit}</span>
                          ) : (
                            <select
                              aria-label="Finished batch yield unit"
                              value={yieldUnit}
                              onChange={(e) => {
                                const nextUnit = e.target.value;
                                if ((nextUnit === "fl oz") !== volumeOutput) {
                                  edit();
                                  setDraft({
                                    ...draft,
                                    batchYieldOz: null,
                                    batchYieldFlOz: null,
                                  });
                                } else if (draft.batchYieldOz !== null) {
                                  edit();
                                  const entered =
                                    draft.batchYieldOz /
                                    (yieldUnit === "lb" ? 16 : 1);
                                  setDraft({
                                    ...draft,
                                    batchYieldOz:
                                      entered * (nextUnit === "lb" ? 16 : 1),
                                  });
                                }
                                setYieldUnit(nextUnit);
                              }}
                            >
                              <option value="oz">oz</option>
                              <option value="lb">lb</option>
                              <option value="fl oz">fl oz</option>
                            </select>
                          )}
                        </div>
                        {mode === "edit" && (
                          <small className={styles.muted}>
                            {batchYieldHistoryNote}
                          </small>
                        )}
                        {sourceVolume != null && volumeOutput && (
                          <small className={styles.muted}>
                            Source batch volume: {sourceVolume} fl oz
                          </small>
                        )}
                      </div>
                    )}
                    {!yieldOnly && (
                      <div className={styles.dateField}>
                        <label className={styles.label}>
                          Starts on (Central time)
                          <input
                            type="date"
                            required
                            value={date}
                            disabled={saving || loading}
                            onChange={(e) => changeDate(e.target.value)}
                          />
                          <small className={styles.muted}>
                            {mode === "edit"
                              ? "Ingredient changes start on this date."
                              : "Costs use this version from this date."}
                          </small>
                        </label>
                      </div>
                    )}
                  </div>
                </section>
                <section className={styles.card}>
                  <h2>What goes in it</h2>
                  {lines.length > 0 ? (
                    <div className={styles.columnHead} aria-hidden="true">
                      <span>Ingredient or prep</span>
                      <span>
                        Amount per {draft.kind === "prep" ? "batch" : "item"}
                      </span>
                      <span>Cost</span>
                      <span />
                    </div>
                  ) : (
                    <p className={styles.empty}>
                      Add the ingredients and preps used in this recipe.
                    </p>
                  )}
                  {previewError && (
                    <div role="alert" className={styles.notice}>
                      Unable to preview cost. {previewError}{" "}
                      <button
                        type="button"
                        className={shared.secondaryButton}
                        onClick={() => setPreviewRetry((n) => n + 1)}
                      >
                        Retry preview
                      </button>
                    </div>
                  )}
                  {measurementNotice && (
                    <p role="status" className={styles.measurementNotice}>
                      {measurementNotice}
                    </p>
                  )}
                  <div className={styles.lines}>
                    {lines.map((line, index) => {
                      const price = preview?.lines[readyKeys.indexOf(line.key)];
                      const label = lineName(line, names);
                      const fixedUnit = unitForLine(line);
                      const liquid = fixedUnit === "fl oz";
                      const counted = fixedUnit === "ea";
                      const unit = editablePortionUnit(line.unit, fixedUnit);
                      const { original } = line;
                      const workbookUnit =
                        original?.unit &&
                        !editablePortionUnit(original.unit, fixedUnit)
                          ? original.unit
                          : null;
                      const usingWorkbookUnit =
                        !!workbookUnit && line.unit === workbookUnit;
                      const displayedQuantity =
                        liquid && !usingWorkbookUnit
                          ? fluidOunces(line)
                          : line.quantity;
                      const reference = recipeWeight(line);
                      const workbookAmount = line.sourceComponentId
                        ? importedAmounts.get(line.sourceComponentId)
                        : undefined;
                      const bagWeightOz = counted
                        ? workbookAmount?.bagWeightOz
                        : undefined;
                      const suggestedVolume = liquid
                        ? workbookVolumeSuggestion(
                            line,
                            original,
                            workbookAmount,
                          )
                        : null;
                      const needsVolume =
                        liquid && original && fluidOunces(original) === null;
                      const showWorkbookPortion =
                        workbookAmount?.quantity != null &&
                        !!workbookAmount.unit &&
                        suggestedVolume === null &&
                        (workbookAmount.quantity !== line.quantity ||
                          workbookAmount.unit !== line.unit ||
                          !unit);
                      const measurements = price?.measurementOptions ?? [];
                      const review = price?.portionReview;
                      const yieldId = review?.flagId?.startsWith("prep_yield:")
                        ? review.flagId.slice("prep_yield:".length)
                        : null;
                      const prep = yieldId ? choicesById.get(yieldId) : null;
                      const yieldToAdd =
                        prep?.type === "prep" && review?.yieldUnit
                          ? {
                              id: prep.id,
                              name: prep.name,
                              unit: review.yieldUnit,
                            }
                          : null;
                      const reviewableSource =
                        mode === "edit" &&
                        sourceId &&
                        (line.sourceComponentId ||
                          review?.recipeId === sourceId) &&
                        original &&
                        original.ingredientId === line.ingredientId &&
                        original.subRecipeId === line.subRecipeId &&
                        original.quantity === line.quantity &&
                        original.unit === line.unit;
                      const canReview =
                        !!reviewableSource || !!line.subRecipeId;
                      const lineScope: RecipeLineScope = {
                        recipeId: reviewableSource
                          ? sourceId
                          : (line.subRecipeId ?? ""),
                        componentId: reviewableSource
                          ? (line.sourceComponentId ?? review?.componentId)
                          : undefined,
                        ingredientId: line.ingredientId ?? undefined,
                        subRecipeId: line.subRecipeId ?? undefined,
                        review:
                          reviewableSource || review?.recipeId !== sourceId
                            ? review
                            : undefined,
                        reviews: price?.portionReviews?.filter(
                          (r) => reviewableSource || r.recipeId !== sourceId,
                        ),
                      };
                      const directMeasurements =
                        !fixedUnit &&
                        reference &&
                        measurements.length > 0 &&
                        measurements.every(
                          (m) => m.ingredientId === line.ingredientId,
                        );
                      return (
                        <div key={line.key} className={styles.line}>
                          <div className={styles.lineGrid}>
                            <div className={styles.item}>
                              {line.subRecipeId || line.ingredientId ? (
                                <Link
                                  href={recipeCatalogTarget(
                                    line.subRecipeId
                                      ? {
                                          recipeId: line.subRecipeId,
                                          effectiveDate: date,
                                        }
                                      : {
                                          ingredientId: line.ingredientId!,
                                          effectiveDate: date,
                                        },
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  prefetch={false}
                                  className={styles.componentLink}
                                  aria-label={
                                    label + " details (opens in a new tab)"
                                  }
                                >
                                  {label}{" "}
                                  <i
                                    className="ri-external-link-line"
                                    aria-hidden="true"
                                  />
                                </Link>
                              ) : (
                                <strong>{label}</strong>
                              )}
                              <small>
                                {line.subRecipeId
                                  ? "Prep recipe"
                                  : "Ingredient"}
                                {bagWeightOz && ` · ${bagWeightOz} oz per bag`}
                                {price?.cost != null &&
                                  unit &&
                                  displayedQuantity != null &&
                                  displayedQuantity > 0 && (
                                    <>
                                      {" "}
                                      · {amount(
                                        price.cost / displayedQuantity,
                                      )}{" "}
                                      / {unit === "ea" ? "each" : unit}
                                    </>
                                  )}
                              </small>
                              {showWorkbookPortion && (
                                <small>
                                  Workbook portion: {workbookAmount.quantity}{" "}
                                  {workbookAmount.unit}{" "}
                                  {draft.kind === "prep"
                                    ? "per batch"
                                    : "per recipe"}
                                </small>
                              )}
                              {original &&
                                original.quantity !== null &&
                                !(
                                  showWorkbookPortion &&
                                  original.quantity ===
                                    workbookAmount?.quantity &&
                                  original.unit === workbookAmount.unit
                                ) &&
                                !needsVolume &&
                                !editablePortionUnit(
                                  original.unit,
                                  fixedUnit,
                                ) && (
                                  <small>
                                    Previous amount: {formatQuantity(original)}
                                  </small>
                                )}
                              {needsVolume && (
                                <small id={"portion-note-" + line.key}>
                                  {mode === "duplicate"
                                    ? "Source portion"
                                    : "Saved portion"}
                                  : {formatQuantity(original)}
                                  {recipeWeight(original)
                                    ? " by weight"
                                    : ""}.{" "}
                                  {unit === "fl oz"
                                    ? "Save the recipe to apply the new volume."
                                    : "Enter a volume to change this portion, then save the recipe."}
                                </small>
                              )}
                              {suggestedVolume !== null && (
                                <button
                                  type="button"
                                  className={styles.measurementButton}
                                  onClick={() =>
                                    updateLine(line.key, {
                                      quantity: suggestedVolume,
                                      unit: "fl oz",
                                    })
                                  }
                                >
                                  Use {suggestedVolume} fl oz from workbook
                                </button>
                              )}
                            </div>
                            <div className={styles.quantity}>
                              <input
                                id={"recipe-portion-" + line.key}
                                aria-invalid={
                                  Boolean(saveError) &&
                                  !readyKeys.includes(line.key)
                                }
                                ref={
                                  index + 1 === initialPosition
                                    ? focusedLine
                                    : undefined
                                }
                                aria-label={
                                  label +
                                  (usingWorkbookUnit
                                    ? " workbook quantity"
                                    : liquid
                                      ? " volume in fl oz"
                                      : counted
                                        ? " count"
                                        : " quantity")
                                }
                                aria-describedby={
                                  needsVolume
                                    ? "portion-note-" + line.key
                                    : undefined
                                }
                                type="number"
                                step="any"
                                min="0"
                                required
                                readOnly={usingWorkbookUnit}
                                title={
                                  usingWorkbookUnit
                                    ? "Original workbook amount. Choose a measured unit to enter a different portion."
                                    : undefined
                                }
                                value={
                                  unit || usingWorkbookUnit
                                    ? (displayedQuantity ?? "")
                                    : ""
                                }
                                placeholder={
                                  liquid
                                    ? (suggestedVolume?.toString() ?? "Volume")
                                    : counted
                                      ? "Count"
                                      : "Weight"
                                }
                                onChange={(e) =>
                                  updateLine(line.key, {
                                    quantity:
                                      e.target.value === ""
                                        ? null
                                        : Number(e.target.value),
                                    unit: fixedUnit ?? unit ?? "oz",
                                  })
                                }
                              />
                              {fixedUnit && !workbookUnit ? (
                                <span>
                                  {bagWeightOz
                                    ? line.quantity === 1
                                      ? "bag"
                                      : "bags"
                                    : counted
                                      ? "each"
                                      : "fl oz"}
                                </span>
                              ) : (
                                <select
                                  aria-label={label + " unit"}
                                  value={
                                    usingWorkbookUnit
                                      ? workbookUnit!
                                      : unit || fixedUnit || "oz"
                                  }
                                  onChange={(e) => {
                                    const next = e.target.value;
                                    updateLine(line.key, {
                                      unit: next,
                                      quantity:
                                        next === workbookUnit
                                          ? (original?.quantity ?? null)
                                          : unit
                                            ? line.quantity
                                            : null,
                                    });
                                  }}
                                >
                                  {workbookUnit && (
                                    <option value={workbookUnit}>
                                      {workbookUnit} (workbook)
                                    </option>
                                  )}
                                  {fixedUnit ? (
                                    <option value={fixedUnit}>
                                      {counted ? "each" : "fl oz"}
                                    </option>
                                  ) : (
                                    <>
                                      <option value="oz">oz</option>
                                      <option value="lb">lb</option>
                                    </>
                                  )}
                                </select>
                              )}
                            </div>
                            <div className={styles.price}>
                              {!price &&
                                (pricing && readyKeys.includes(line.key) ? (
                                  <RecipeSkeleton variant="line" />
                                ) : (
                                  <span aria-label="Cost pending">—</span>
                                ))}
                              {price && (
                                <>
                                  <strong>
                                    {price.cost !== null
                                      ? amount(price.cost)
                                      : price.knownSubtotal !== null
                                        ? amount(price.knownSubtotal) +
                                          " known · Pending"
                                        : "Pending"}
                                  </strong>
                                  {price.priceEnd && (
                                    <small>
                                      Price{" "}
                                      {price.priceStart &&
                                      price.priceStart !== price.priceEnd
                                        ? dateLabel(price.priceStart) + " – "
                                        : ""}
                                      {dateLabel(price.priceEnd)}
                                    </small>
                                  )}
                                  {line.subRecipeId &&
                                    !!price.ingredientPrices?.length && (
                                      <details className={styles.nestedPrices}>
                                        <summary>
                                          Ingredient price dates
                                        </summary>
                                        <ul>
                                          {price.ingredientPrices.map(
                                            (ingredient, i) => (
                                              <li
                                                key={
                                                  ingredient.ingredientId + i
                                                }
                                              >
                                                {ingredient.name} ·{" "}
                                                {ingredient.priceEnd
                                                  ? dateLabel(
                                                      ingredient.priceEnd,
                                                    )
                                                  : "Price pending"}
                                              </li>
                                            ),
                                          )}
                                        </ul>
                                      </details>
                                    )}
                                  {price.missingReason &&
                                    !(
                                      directMeasurements &&
                                      price.missingReason ===
                                        "Portion conversion needed"
                                    ) && <small>{price.missingReason}</small>}
                                  {yieldToAdd && (
                                    <button
                                      type="button"
                                      className={styles.yieldButton}
                                      aria-haspopup="dialog"
                                      onClick={() => setYieldTarget(yieldToAdd)}
                                    >
                                      Add batch yield
                                    </button>
                                  )}
                                  {!yieldToAdd &&
                                    !measurements.length &&
                                    canReview &&
                                    (review ||
                                      price.missingReason ===
                                        "Portion conversion needed") && (
                                      <button
                                        type="button"
                                        className={styles.measurementButton}
                                        aria-haspopup="dialog"
                                        onClick={() =>
                                          setReviewTarget({
                                            scope: lineScope,
                                            name: reviewableSource
                                              ? draft.name
                                              : label,
                                          })
                                        }
                                      >
                                        Review measurement
                                      </button>
                                    )}
                                  {!fixedUnit &&
                                    !directMeasurements &&
                                    !!price.measurementOptions?.length && (
                                      <button
                                        type="button"
                                        className={styles.measurementButton}
                                        aria-haspopup="dialog"
                                        onClick={() =>
                                          setMeasurementOptions(
                                            price.measurementOptions!,
                                          )
                                        }
                                      >
                                        {price.measurementOptions.length > 1
                                          ? `Product measurements (${price.measurementOptions.length})`
                                          : price.measurementOptions[0]
                                                .weightOz === null
                                            ? "Add product measurement"
                                            : "Edit product measurement"}
                                      </button>
                                    )}
                                </>
                              )}
                            </div>
                            <div className={styles.lineActions}>
                              <button
                                type="button"
                                className={styles.iconButton}
                                aria-label={"Swap " + label}
                                title={"Swap " + label}
                                onClick={() => setPicker(line.key)}
                              >
                                <i
                                  className="ri-arrow-left-right-line"
                                  aria-hidden="true"
                                />
                              </button>
                              <button
                                type="button"
                                className={styles.iconButton}
                                aria-label={"Remove " + label}
                                title={"Remove " + label}
                                onClick={() => {
                                  edit();
                                  setLines((prev) =>
                                    prev.filter((row) => row.key !== line.key),
                                  );
                                  setPicker(null);
                                }}
                              >
                                <i
                                  className="ri-delete-bin-line"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </div>
                          {directMeasurements &&
                            reference &&
                            measurements.map((product) => (
                              <InlineProductMeasurement
                                key={[
                                  product.ingredientId,
                                  product.productId,
                                  date,
                                  reference.ounces,
                                  product.weightOz,
                                ].join(":")}
                                product={product}
                                portion={reference}
                                showProductName={measurements.length > 1}
                                date={date}
                                onRefresh={refreshMeasurement}
                              />
                            ))}
                          {picker === line.key && (
                            <ChooseComponent
                              date={date}
                              priceCache={pickerPrices}
                              options={allowed}
                              current={
                                line.ingredientId ??
                                line.subRecipeId ??
                                undefined
                              }
                              onChoose={choose}
                              onCancel={() => setPicker(null)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {picker === "add" ? (
                    <ChooseComponent
                      date={date}
                      priceCache={pickerPrices}
                      options={allowed}
                      onChoose={choose}
                      onCancel={() => setPicker(null)}
                    />
                  ) : (
                    <button
                      type="button"
                      className={shared.secondaryButton}
                      onClick={() => setPicker("add")}
                    >
                      <i className="ri-add-line" aria-hidden="true" /> Add
                      ingredient or prep
                    </button>
                  )}
                </section>
                {draft.kind === "prep" && (
                  <section
                    className={styles.alternativeCard}
                    aria-label="Purchased alternative"
                  >
                    <div className={styles.alternativeIntro}>
                      <div className={styles.alternativeHeading}>
                        <h2>Purchased alternative</h2>
                        <span>Optional</span>
                      </div>
                      <p id="alternative-help">
                        Used when a store can’t price the house-made prep.
                      </p>
                    </div>
                    <div className={styles.alternativeField}>
                      {picker === "alternative" ? (
                        <ChooseComponent
                          ingredientsOnly
                          date={date}
                          priceCache={pickerPrices}
                          options={choices}
                          current={draft.alternativeIngredientId ?? undefined}
                          onChoose={(option) => {
                            edit();
                            setDraft({
                              ...draft,
                              alternativeIngredientId: option.id,
                            });
                            setPicker(null);
                          }}
                          onCancel={() => setPicker(null)}
                        />
                      ) : (
                        <div className={styles.ingredientControl}>
                          <button
                            type="button"
                            className={styles.ingredientTrigger}
                            aria-describedby="alternative-help"
                            aria-label={
                              draft.alternativeIngredientId
                                ? "Change purchased ingredient: " +
                                  (names.get(draft.alternativeIngredientId) ??
                                    "Unavailable ingredient")
                                : "Choose purchased ingredient"
                            }
                            onClick={() => setPicker("alternative")}
                          >
                            <i
                              aria-hidden="true"
                              className={
                                draft.alternativeIngredientId
                                  ? "ri-leaf-line"
                                  : "ri-search-line"
                              }
                            />
                            <span>
                              {draft.alternativeIngredientId
                                ? (names.get(draft.alternativeIngredientId) ??
                                  "Unavailable ingredient")
                                : "Choose ingredient…"}
                            </span>
                            <i
                              aria-hidden="true"
                              className="ri-arrow-down-s-line"
                            />
                          </button>
                          {draft.alternativeIngredientId && (
                            <button
                              type="button"
                              className={styles.clearAlternative}
                              aria-label="Remove purchased alternative"
                              title="Remove purchased alternative"
                              onClick={() => {
                                edit();
                                setDraft({
                                  ...draft,
                                  alternativeIngredientId: null,
                                });
                              }}
                            >
                              <i aria-hidden="true" className="ri-close-line" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                )}
                {mode === "edit" && state && (
                  <RecipeHistory history={state.history} names={names} />
                )}
              </div>
              <aside
                className={styles.summary}
                aria-label="Recipe cost and saving"
              >
                <div aria-live="polite">
                  <h2>Cost per {draft.kind === "prep" ? "batch" : "item"}</h2>
                  {pricing ? (
                    <RecipeSkeleton
                      variant="line"
                      label="Calculating recipe cost"
                    />
                  ) : (
                    <strong className={styles.summaryCost}>
                      {preview?.knownSubtotal != null || preview?.total != null
                        ? amount(preview.total ?? preview.knownSubtotal)
                        : "—"}
                    </strong>
                  )}
                  {preview &&
                    (missingAmounts > 0 || preview.total === null) && (
                      <div className={styles.muted}>Known subtotal</div>
                    )}
                  {missingAmounts > 0 && (
                    <p className={styles.missing}>
                      {missingAmounts}{" "}
                      {missingAmounts === 1 ? "line needs" : "lines need"} an
                      amount.
                    </p>
                  )}
                  {!!preview?.pendingCount && (
                    <p className={styles.missing}>
                      {preview.pendingCount}{" "}
                      {preview.pendingCount === 1
                        ? "line still needs"
                        : "lines still need"}{" "}
                      a cost. You can save now and add missing measurements
                      later in Flags.
                    </p>
                  )}
                </div>
                {impact.length > 0 && (
                  <div className={styles.impact}>
                    <details>
                      <summary>
                        {impact.length}{" "}
                        {impact.length === 1 ? "recipe uses" : "recipes use"}{" "}
                        this {draft.kind === "prep" ? "prep" : "recipe"}
                      </summary>
                      <ul>
                        {impact.map((item) => (
                          <li key={item.recipeId}>{item.name}</li>
                        ))}
                      </ul>
                    </details>
                    <label>
                      <input
                        type="checkbox"
                        checked={ack}
                        onChange={(e) => setAck(e.target.checked)}
                      />
                      Apply to all {impact.length}{" "}
                      {impact.length === 1 ? "recipe" : "recipes"}
                    </label>
                  </div>
                )}
                {saveError && (
                  <div className={styles.notice} role="alert">
                    {saveError}{" "}
                    {conflict && (
                      <button
                        type="button"
                        className={shared.secondaryButton}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Reload this recipe and discard your unsaved changes?",
                            )
                          )
                            setRefresh((n) => n + 1);
                        }}
                      >
                        Reload recipe
                      </button>
                    )}
                  </div>
                )}
                <div className={styles.saveActions}>
                  <button
                    type="submit"
                    className={shared.primaryButton}
                    disabled={
                      conflict ||
                      !definition.name ||
                      !lines.length ||
                      (mode === "edit" && !dirty) ||
                      (!!impact.length && !ack)
                    }
                  >
                    {saving
                      ? "Saving…"
                      : yieldOnly
                        ? "Save batch yield"
                        : date > businessDate()
                          ? "Schedule for " + dateLabel(date)
                          : mode === "edit"
                            ? "Save changes"
                            : "Save recipe"}
                  </button>
                  <button
                    type="button"
                    className={shared.secondaryButton}
                    onClick={leave}
                  >
                    Cancel
                  </button>
                </div>
              </aside>
            </div>
          </fieldset>
        </form>
      )}
    </main>
  );
}
