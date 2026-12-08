import React, { useEffect, useId, useRef, useState } from "react";
import RecipeSkeleton from "./RecipeSkeleton";
import { FullWorkbookRecipe } from "./RecipeFlagDetail";
import { getRecipeEditorState, type RecipeChange } from "./recipeEditorApi";
import {
  dateLabel,
  describeChange,
  isBatchYieldOnlyChange,
} from "./recipeEditorDisplay";
import type { CatalogRecipe } from "./types";
import css from "./CatalogDetail.module.css";

export function DetailDrawer({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={css.drawer}
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          onClose();
      }}
    >
      <div className={css.drawerHead}>
        <h2 id={title}>{label}</h2>
        <button
          type="button"
          className={css.close}
          aria-label="Close details"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function WorkbookDrawer({
  recipe,
  onClose,
}: {
  recipe: CatalogRecipe;
  onClose: () => void;
}) {
  return (
    <DetailDrawer label="Original workbook rows" onClose={onClose}>
      <h3>{recipe.name}</h3>
      <p className={css.meta}>{recipe.source.fileName}</p>
      <FullWorkbookRecipe
        id={recipe.recipeId}
        name={recipe.name}
        kind={recipe.recipeType === "prep" ? "prep" : "recipe"}
        openLinksInNewTab
      />
    </DetailDrawer>
  );
}

export function CatalogRecipeHistory({
  recipe,
  asOf,
  canEdit,
}: {
  recipe: CatalogRecipe;
  asOf: string;
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<RecipeChange[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || !canEdit) return;
    const request = new AbortController();
    setError(false);
    setHistory(null);
    getRecipeEditorState(recipe.recipeId, asOf, request.signal)
      .then((data) => {
        if (!request.signal.aborted) setHistory(data.history);
      })
      .catch(() => {
        if (!request.signal.aborted) setError(true);
      });
    return () => request.abort();
  }, [recipe.recipeId, asOf, open, canEdit, attempt]);
  const names = new Map<string, string>();
  for (const line of recipe.components) {
    if (line.recipe) names.set(line.recipe.recipeId, line.recipe.name);
    if (line.ingredient)
      names.set(line.ingredient.ingredientId, line.ingredient.name);
  }
  if (!canEdit && !recipe.source.fileName && !recipe.effectiveFrom) return null;
  return (
    <details
      className={css.history}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{canEdit ? "Change history" : "Recipe source"}</summary>
      {open && (
        <div>
          {canEdit &&
            (error ? (
              <p role="alert">
                Couldn’t load changes.{" "}
                <button
                  type="button"
                  className={css.link}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Try again
                </button>
              </p>
            ) : history === null ? (
              <RecipeSkeleton
                variant="rows"
                rows={2}
                label="Loading recipe changes"
              />
            ) : (
              <ul>
                {history.map((entry) => (
                  <li key={entry.recordedAt + entry.effectiveDate}>
                    <b>{describeChange(entry, names).join(" · ")}</b>
                    <small>
                      {isBatchYieldOnlyChange(
                        entry.previousDefinition,
                        entry.definition,
                      )
                        ? "Saved " + new Date(entry.recordedAt).toLocaleString()
                        : "Effective " + dateLabel(entry.effectiveDate)}{" "}
                      · {entry.actorEmail}
                    </small>
                  </li>
                ))}
              </ul>
            ))}
          {recipe.source.fileName ? (
            <p>
              Imported from {recipe.source.fileName}
              {recipe.source.importedAt && (
                <small>
                  {dateLabel(recipe.source.importedAt.slice(0, 10))}
                </small>
              )}
            </p>
          ) : recipe.effectiveFrom ? (
            <p>Effective {dateLabel(recipe.effectiveFrom)}</p>
          ) : (
            canEdit && history?.length === 0 && <p>No changes recorded.</p>
          )}
        </div>
      )}
    </details>
  );
}
