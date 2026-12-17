import React, { useId, useRef, useState } from "react";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import { saveServingGroup } from "./recipeEditorApi";
import { FullWorkbookRecipe, WorkbookTable } from "./RecipeFlagDetail";
import {
  recipeCount,
  portionReviewQuestion,
  workbookQuantity,
  type ReviewQuestion,
} from "./recipeFlagSubjects";
import type { FlagUnit, RecipeFlag } from "./recipeFlagsApi";
import styles from "./RecipeFlags.module.css";

function RecipePortionRow({
  member,
  checked,
  onSelect,
  disabled,
  perWorkbookUnit,
  measurement,
}: {
  member: RecipeFlag;
  checked: boolean;
  onSelect?: (checked: boolean) => void;
  disabled: boolean;
  perWorkbookUnit?: string;
  measurement?: { quantity: number; unit: FlagUnit };
}) {
  const region = useId();
  const [panel, setPanel] = useState<"unopened" | "open" | "closed">(
    "unopened",
  );
  const expanded = panel === "open";
  const source = member.recipeSource;
  const row = member.workbookLine;
  const rowAmount =
    measurement && row?.quantity
      ? Number(row.quantity) * measurement.quantity
      : undefined;
  return (
    <li className={styles.member}>
      <div className={styles.memberBar}>
        {onSelect ? (
          <label className={styles.memberName}>
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => onSelect(e.target.checked)}
            />
            {member.recipeName}
          </label>
        ) : (
          <span>{member.recipeName}</span>
        )}
        {perWorkbookUnit && row && (
          <span className={styles.rowPortion}>
            {workbookQuantity(row)} × “{row.unit}”
            {measurement &&
              rowAmount !== undefined &&
              Number.isFinite(rowAmount) && (
                <>
                  {" "}
                  ={" "}
                  {rowAmount.toLocaleString("en-US", {
                    maximumSignificantDigits: 12,
                  })}{" "}
                  {measurement.unit}
                </>
              )}
          </span>
        )}
        <button
          type="button"
          className={styles.ingredientToggle}
          aria-expanded={expanded}
          aria-controls={region}
          aria-label={
            (expanded ? "Hide" : "Show") +
            " ingredients for " +
            member.recipeName
          }
          onClick={() => setPanel(expanded ? "closed" : "open")}
        >
          {expanded ? "Hide ingredients" : "Show ingredients"}
        </button>
      </div>
      <div id={region} hidden={!expanded} className={styles.memberContents}>
        {panel !== "unopened" &&
          (source.workbookId ? (
            <FullWorkbookRecipe
              key={source.workbookId}
              id={source.workbookId}
              name={source.workbookName ?? member.recipeName}
              kind={source.kind}
              ingredientsFor={
                member.targetSource.workbookId ?? member.targetSource.id
              }
            />
          ) : (
            <p className={styles.noRow}>
              Workbook ingredients are unavailable for this recipe.
            </p>
          ))}
        {expanded && row && (
          <details>
            <summary>Workbook row {row.row}</summary>
            <WorkbookTable
              rows={[{ line: row, child: member.targetSource }]}
              parent={member.recipeSource}
            />
          </details>
        )}
      </div>
    </li>
  );
}

export function ServingGroupReview({
  question,
  date,
  canReview,
  yieldLink,
  onSaved,
  onRefresh,
}: {
  question: Extract<ReviewQuestion, { type: "shared" }>;
  date: string;
  canReview: boolean;
  yieldLink?: React.ReactNode;
  onSaved: (scope: string, memberIds: string[]) => void;
  onRefresh: () => void;
}) {
  const { members, group } = question;
  const first = members[0];
  const scope = recipeCount(members);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<FlagUnit>(first.allowedUnits[0]);
  const [selected, setSelected] = useState(
    () => new Set(members.map((m) => m.id)),
  );
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const identity = useRef<{ key: string; requestId: string } | null>(null);
  const sending = useRef(false);
  const quantity = Number(amount);
  const valid =
    Number.isFinite(quantity) &&
    quantity > 0 &&
    first.allowedUnits.includes(unit);
  const selectedRows = members.filter((m) => selected.has(m.id));
  const selectedScope = recipeCount(selectedRows);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (
      !canReview ||
      !valid ||
      stale ||
      sending.current ||
      !selectedRows.length
    )
      return;
    sending.current = true;
    setSaving(true);
    setError("");
    const input = {
      groupId: group.id,
      expectedRevision: group.expectedRevision,
      memberIds: selectedRows.map((m) => m.id),
      effectiveDate: date,
      quantity,
      unit,
    };
    try {
      const key = JSON.stringify(input);
      if (identity.current?.key !== key)
        identity.current = { key, requestId: crypto.randomUUID() };
      await saveServingGroup({
        ...input,
        requestId: identity.current.requestId,
      });
      onSaved(selectedScope, input.memberIds);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn’t save these portions.",
      );
      setStale(e instanceof ApiError && (e.status === 409 || e.status === 403));
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <section className={styles.detailCard}>
      <h2>{portionReviewQuestion(first, unit, group)}</h2>
      {group.perWorkbookUnit && (
        <p className={styles.context}>
          Each selected recipe uses this amount multiplied by its workbook
          quantity.
        </p>
      )}
      <form onSubmit={submit}>
        {canReview && (
          <div className={styles.measurement}>
            <label>
              {group.perWorkbookUnit
                ? "Amount per workbook unit"
                : unit === "fl oz"
                  ? "Volume of this portion"
                  : unit === "ea"
                    ? "Count for this portion"
                    : "Weight of this portion"}{" "}
              ({unit})
              <input
                type="number"
                inputMode="decimal"
                placeholder="Amount"
                min="0"
                step="any"
                required
                value={amount}
                disabled={saving || stale}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {first.allowedUnits.length > 1 && (
              <label>
                Unit
                <select
                  value={unit}
                  disabled={saving || stale}
                  onChange={(e) => {
                    setUnit(e.target.value as FlagUnit);
                    setAmount("");
                  }}
                >
                  {first.allowedUnits.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <details className={styles.recipeSelection}>
          <summary>
            {canReview
              ? "Apply to recipes · " +
                selectedRows.length +
                " of " +
                members.length +
                " selected"
              : "Recipes (" + members.length + ")"}
          </summary>
          {canReview && (
            <label className={styles.selectAll}>
              <input
                type="checkbox"
                checked={selected.size === members.length}
                ref={(el) => {
                  if (el)
                    el.indeterminate =
                      selected.size > 0 && selected.size < members.length;
                }}
                disabled={saving || stale}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? new Set(members.map((m) => m.id))
                      : new Set(),
                  )
                }
              />
              Select all {scope}
            </label>
          )}
          <ul className={styles.groupRecipes}>
            {members.map((m) => (
              <RecipePortionRow
                key={m.id}
                member={m}
                perWorkbookUnit={group.perWorkbookUnit}
                measurement={
                  group.perWorkbookUnit && valid && selected.has(m.id)
                    ? { quantity, unit }
                    : undefined
                }
                checked={selected.has(m.id)}
                disabled={saving || stale}
                onSelect={
                  canReview
                    ? (checked) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(m.id);
                          else next.delete(m.id);
                          return next;
                        })
                    : undefined
                }
              />
            ))}
          </ul>
        </details>
        {group.needsYieldFor.includes(unit) && yieldLink}
        {canReview && (
          <>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <footer className={styles.reviewFooter}>
              {stale ? (
                <button
                  type="button"
                  className={shared.secondaryButton}
                  onClick={onRefresh}
                >
                  Refresh flags
                </button>
              ) : (
                <button
                  type="submit"
                  className={shared.primaryButton}
                  disabled={saving || !valid || !selectedRows.length}
                >
                  {saving
                    ? "Saving…"
                    : group.perWorkbookUnit
                      ? `Save for ${selectedScope}`
                      : valid && selectedRows.length
                        ? `Save ${quantity} ${unit} per item for ${selectedScope}`
                        : "Save portion"}
                </button>
              )}
            </footer>
          </>
        )}
      </form>
    </section>
  );
}
