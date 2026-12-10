import React, { useRef, useState, type ReactNode } from "react";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import { savePortionGroup } from "./recipeEditorApi";
import {
  portionGroupScope,
  type RecipeFlag,
  type FlagUnit,
} from "./recipeFlagsApi";
import styles from "./RecipeFlags.module.css";

export function WorkbookUnitReview({
  flag,
  date,
  canReview,
  onSaved,
  onRefresh,
  children,
}: {
  flag: RecipeFlag;
  date: string;
  canReview: boolean;
  onSaved: () => void;
  onRefresh: () => void;
  children: (measurement?: { quantity: number; unit: FlagUnit }) => ReactNode;
}) {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [amount, setAmount] = useState("");
  const group = flag.portionGroup!;
  const source = group.members[0];
  const measuredRatio = Number(amount) / source.sourceQuantity;
  const valid = Number.isFinite(measuredRatio) && measuredRatio > 0;
  const unit = flag.allowedUnits[0];
  const ounce = flag.id.startsWith("workbook_oz:");
  async function confirm(selectedUnit?: "oz" | "fl oz") {
    if (pending.current || stale || !canReview || (measuring && !valid)) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await savePortionGroup({
        flagId: flag.id,
        effectiveDate: date,
        expectedRevision: flag.expectedRevision,
        ...(selectedUnit && { unit: selectedUnit }),
        quantity: measuring ? measuredRatio : 1,
        ...(measuring && { workbookReview: "measurement" }),
      });
      onSaved();
    } catch (e) {
      setStale(e instanceof ApiError && e.status === 409);
      setError(
        e instanceof Error ? e.message : "Couldn’t save the workbook unit.",
      );
    } finally {
      setSaving(false);
      pending.current = false;
    }
  }
  return (
    <section className={styles.detailCard}>
      <h2>{flag.question}</h2>
      {measuring && (
        <label className={styles.field}>
          How many {unit} does {source.workbookAmount} of {flag.targetName}{" "}
          measure?
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={amount}
            autoFocus
            disabled={saving || stale}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
      )}
      {children(
        canReview && measuring && valid
          ? { quantity: measuredRatio, unit }
          : undefined,
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {canReview && (
        <footer className={styles.reviewFooter}>
          {stale ? (
            <button
              type="button"
              className={shared.primaryButton}
              onClick={onRefresh}
            >
              Refresh flags
            </button>
          ) : ounce ? (
            <>
              <button
                type="button"
                className={shared.secondaryButton}
                disabled={saving}
                onClick={() => confirm("oz")}
              >
                Weigh it (oz)
              </button>
              <button
                type="button"
                className={shared.secondaryButton}
                disabled={saving}
                onClick={() => confirm("fl oz")}
              >
                Measure volume (fl oz)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={shared.secondaryButton}
                disabled={saving}
                onClick={() => {
                  setError("");
                  setMeasuring(!measuring);
                }}
              >
                {measuring ? "Back" : "Enter a measured amount"}
              </button>
              <button
                type="button"
                className={shared.primaryButton}
                disabled={saving || (measuring && !valid)}
                onClick={() => confirm()}
              >
                {saving
                  ? "Saving…"
                  : measuring
                    ? `Save measurement for ${portionGroupScope(group)}`
                    : `Yes, confirm ${unit} for ${portionGroupScope(group)}`}
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  );
}
