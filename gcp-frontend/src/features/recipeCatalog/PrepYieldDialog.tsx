import dynamic from "next/dynamic";
import React, { useEffect, useRef, useState } from "react";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  getRecipeEditorState,
  publishRecipe,
  type EditorState,
  type PrepBatchUnit,
} from "./recipeEditorApi";
import {
  batchYieldHistoryNote,
  batchYieldUnits,
  batchYieldValues,
  type BatchYieldInputUnit,
} from "./recipeEditorDisplay";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeEditor.module.css";

const FullWorkbookRecipe = dynamic(
  () =>
    import("./RecipeFlagDetail").then((module) => module.FullWorkbookRecipe),
  {
    loading: () => (
      <RecipeSkeleton variant="rows" rows={3} label="Loading workbook recipe" />
    ),
  },
);

export type YieldTarget = { id: string; name: string; unit: PrepBatchUnit };

export function PrepYieldDialog({
  prep,
  date,
  onClose,
  onRefresh,
}: {
  prep: YieldTarget;
  date: string;
  onClose: () => void;
  onRefresh: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<EditorState | null>(null);
  const [workbookRequested, setWorkbookRequested] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState<BatchYieldInputUnit>(prep.unit);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const request = useRef<{
    quantity: number;
    unit: BatchYieldInputUnit;
    id: string;
  }>();
  const quantity = Number(value);
  const valid = Number.isFinite(quantity) && quantity > 0;
  const definition = state?.definition;
  const existingYield =
    definition?.batchYieldOz != null || definition?.batchYieldFlOz != null;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    title.current?.focus({ preventScroll: true });
    return () => element.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    getRecipeEditorState(prep.id, date, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.definition?.kind !== "prep")
          throw new Error("This prep is unavailable on the selected date.");
        setState(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(
            err instanceof Error ? err.message : "Could not load this prep.",
          );
      });
    return () => controller.abort();
  }, [prep.id, date, attempt]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || !state || !definition || existingYield || submitting.current)
      return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      if (
        request.current?.quantity !== quantity ||
        request.current.unit !== unit
      )
        request.current = { quantity, unit, id: crypto.randomUUID() };
      await publishRecipe(prep.id, {
        effectiveDate: date,
        definition: {
          ...definition,
          ...batchYieldValues(quantity, unit),
        },
        expectedRevision: state.revision,
        acknowledgedImpactIds: state.impact.map((recipe) => recipe.recipeId),
        requestId: request.current.id,
      });
      onRefresh(`Saved ${quantity} ${unit} per batch of ${prep.name}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onRefresh(
          "This prep changed while you were editing. Review its updated cost before trying again.",
        );
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not save the yield. Please try again.",
        );
      }
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="add-prep-yield-title"
      className={`${styles.measurementDialog} ${styles.prepYieldDialog}`}
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting.current) onClose();
      }}
    >
      <form onSubmit={save}>
        <h2 id="add-prep-yield-title" ref={title} tabIndex={-1}>
          Add batch yield · {definition?.name ?? prep.name}
        </h2>
        {error && (
          <p role="alert" className={styles.notice}>
            {error}
          </p>
        )}
        {!state && !error && (
          <RecipeSkeleton
            variant="rows"
            rows={3}
            label={`Loading ${prep.name}`}
          />
        )}
        {existingYield ? (
          <p>
            {prep.name} already has a saved yield of{" "}
            {definition?.batchYieldFlOz != null
              ? definition.batchYieldFlOz + " fl oz"
              : definition?.batchYieldOz + " oz"}{" "}
            per batch.
          </p>
        ) : (
          state &&
          definition && (
            <>
              <section className={styles.batchInputs}>
                <h3>Ingredients for one batch</h3>
                {definition.lines.length ? (
                  <table aria-label="Ingredients for one batch">
                    <thead>
                      <tr>
                        <th scope="col">Ingredient or recipe</th>
                        <th scope="col">Recipe amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {definition.lines.map((line, index) => (
                        <tr key={line.sourceComponentId ?? index}>
                          <th scope="row">
                            {line.targetName ??
                              (line.subRecipeId ? "Recipe" : "Ingredient")}
                          </th>
                          <td>
                            {line.quantity == null
                              ? "Quantity missing"
                              : `${line.quantity} ${line.unit || "(unit missing)"}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>No ingredients recorded for this date.</p>
                )}
                <details
                  className={styles.batchSource}
                  onToggle={(event) => {
                    if (event.currentTarget.open) setWorkbookRequested(true);
                  }}
                >
                  <summary>Original workbook rows</summary>
                  {workbookRequested && (
                    <FullWorkbookRecipe
                      id={prep.id}
                      name={definition.name}
                      kind="prep"
                      openLinksInNewTab
                    />
                  )}
                </details>
              </section>
              <label className={styles.label} htmlFor="add-prep-yield-amount">
                Finished {unit === "fl oz" ? "volume" : "weight"} of the whole
                batch
              </label>
              <p id="add-prep-yield-help" className={styles.yieldHelp}>
                {unit === "fl oz" ? "Measure the volume of" : "Weigh"} all the
                usable {definition.name} you get after preparing the batch
                above.
              </p>
              <div className={styles.quantity}>
                <input
                  id="add-prep-yield-amount"
                  aria-describedby="add-prep-yield-help"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  required
                  disabled={saving}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                />
                <select
                  aria-label="Batch yield unit"
                  value={unit}
                  disabled={saving}
                  onChange={(event) =>
                    setUnit(event.target.value as BatchYieldInputUnit)
                  }
                >
                  {batchYieldUnits.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              </div>
              <p className={styles.measurementImpact}>
                {batchYieldHistoryNote}
              </p>
              {state.impact.length > 0 && (
                <details className={styles.yieldImpact}>
                  <summary>
                    {state.impact.length} affected{" "}
                    {state.impact.length === 1 ? "recipe" : "recipes"}
                  </summary>
                  <ul>
                    {state.impact.map((recipe) => (
                      <li key={recipe.recipeId}>{recipe.name}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )
        )}
        <div className={styles.actions}>
          {existingYield ? (
            <button
              type="button"
              className={shared.primaryButton}
              onClick={() =>
                onRefresh(
                  "Using the existing batch yield for " + prep.name + ".",
                )
              }
            >
              Refresh cost
            </button>
          ) : state ? (
            <button
              type="submit"
              disabled={saving || !valid}
              className={shared.primaryButton}
            >
              {saving ? "Saving…" : "Save yield"}
            </button>
          ) : (
            error && (
              <button
                type="button"
                className={shared.secondaryButton}
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
            )
          )}
          <button
            type="button"
            className={shared.secondaryButton}
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
