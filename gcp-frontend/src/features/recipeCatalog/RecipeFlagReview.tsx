import React, { useEffect, useRef, useState } from "react";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  getRecipeEditorState,
  saveProductMeasurement,
  savePortionGroup,
  type EditorState,
} from "./recipeEditorApi";
import { publishFlagMeasurement } from "./publishFlagMeasurement";
import { batchYieldHistoryNote, dateLabel } from "./recipeEditorDisplay";
import {
  type ingredientMeasurementPrompt,
  portionGroupScope,
  prepBatchExample,
  type FlagUnit,
  type RecipeFlag,
} from "./recipeFlagsApi";
import {
  portionEstimate,
  portionReviewQuestion,
  reviewsRecipeMeasurement,
} from "./recipeFlagSubjects";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeFlags.module.css";

export function PortionWorkbookAmount({ flag }: { flag: RecipeFlag }) {
  const portion = flag.purchasePortion;
  if (!portion) return null;
  if (flag.portionGroup) {
    const saved = flag.portionGroup.suggestedMeasurement;
    return (
      <>
        <p className={styles.sourceAmount}>
          Applies to {portionGroupScope(flag.portionGroup)} using each recipe’s
          workbook quantity.
        </p>
        {saved && (
          <p className={styles.context} id="previous-portion-measurement">
            {saved.recipeName} uses {saved.purchaseQuantity} {portion.unit}. The
            corresponding workbook amount is {saved.sourceQuantity}{" "}
            {flag.portionGroup.sourceUnit}.
          </p>
        )}
      </>
    );
  }
  return (
    <p className={styles.sourceAmount}>
      {portion.workbookAmount &&
        `The workbook lists ${portion.workbookAmount} of ${portion.ingredientName}. `}
      Supplier pricing is per {portion.unit === "ea" ? "item" : portion.unit}.
    </p>
  );
}

export function RecipeFlagReview({
  flag,
  prompt,
  date,
  onSaved,
  onRefresh,
  groupRows,
}: {
  flag: RecipeFlag;
  prompt?: ReturnType<typeof ingredientMeasurementPrompt>;
  date: string;
  onSaved: () => void;
  onRefresh: () => void;
  groupRows?: (measurement?: {
    quantity: number;
    unit: FlagUnit;
  }) => React.ReactNode;
}) {
  const identity = useRef<{ key: string; requestId: string } | null>(null);
  const savingRef = useRef(false);
  const product = flag.kind === "product_measurement";
  const group = flag.portionGroup;
  const batchGroup = group?.sourceUnit === "Batch";
  const batchExample = prepBatchExample(flag);
  const purchasePortion = flag.purchasePortion;
  const units: FlagUnit[] = purchasePortion
    ? [purchasePortion.unit]
    : product
      ? ["oz"]
      : flag.allowedUnits;
  const initialAmount = prompt?.saved
    ? String(prompt.saved.purchaseQuantity)
    : "";
  const [amount, setAmount] = useState(initialAmount);
  const [unit, setUnit] = useState<FlagUnit | "">(
    batchGroup && units.length > 1 ? "" : units[0],
  );
  const batchUnit =
    batchGroup && (unit === "oz" || unit === "fl oz") ? unit : undefined;
  const [state, setState] = useState<EditorState | null>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadingError, setLoadingError] = useState(false);

  useEffect(() => {
    if (product || group) return;
    const controller = new AbortController();
    setLoadingError(false);
    setError("");
    setState(null);
    void getRecipeEditorState(flag.recipeId, date, controller.signal)
      .then((s) => {
        if (controller.signal.aborted) return;
        if (!s.definition || s.revision !== flag.expectedRevision) {
          setError(
            "This recipe has changed. Refresh the flags to see the latest portion.",
          );
          setStale(true);
        } else setState(s);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            e instanceof Error ? e.message : "Couldn’t load this recipe.",
          );
          setLoadingError(true);
        }
      });
    return () => controller.abort();
  }, [flag, date, product, group, attempt]);
  useEffect(() => {
    if (amount === initialAmount || saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [amount, initialAmount, saving]);

  const affected = product
    ? flag.relatedRecipes
    : (state?.impact ?? []).map((r) => ({ id: r.recipeId, name: r.name }));
  const requiresAck = !product && affected.length > 0;
  const value = prompt
    ? Number(amount) / prompt.sourceQuantity
    : Number(amount) /
      (batchExample?.sourceQuantity ?? flag.productPack?.quantityFlOz ?? 1);
  const ready =
    Number.isFinite(value) &&
    value > 0 &&
    (product
      ? !!flag.ingredientId && !!flag.productId && !!flag.purchaseUnit
      : !!group || !!state) &&
    (!requiresAck || ack) &&
    !stale &&
    !!unit &&
    units.includes(unit) &&
    (!batchGroup || (!!batchUnit && !!batchExample));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || !unit || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (group) {
        await savePortionGroup({
          flagId: flag.id,
          effectiveDate: date,
          expectedRevision: flag.expectedRevision,
          quantity: value,
          ...(batchGroup && batchUnit ? { unit: batchUnit } : {}),
        });
      } else if (
        product &&
        flag.ingredientId &&
        flag.productId &&
        flag.purchaseUnit
      ) {
        await saveProductMeasurement({
          ingredientId: flag.ingredientId,
          productId: flag.productId,
          purchaseUnit: flag.purchaseUnit,
          weightOz: value,
          expectedWeightOz: null,
          effectiveDate: date,
        });
      } else if (state) {
        await publishFlagMeasurement(flag, state, value, unit, date, identity);
      }
      onSaved();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn’t save this measurement.",
      );
      if (e instanceof ApiError && (e.status === 409 || e.status === 403))
        setStale(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <section className={styles.detailCard} aria-labelledby="flag-review-title">
      <form onSubmit={save}>
        <h2 id="flag-review-title">
          {prompt?.question ?? portionReviewQuestion(flag, unit || undefined)}
        </h2>
        <PortionWorkbookAmount flag={flag} />
        {batchExample && (
          <p className={styles.sourceAmount}>
            Workbook amount for this item · {batchExample.workbookAmount}
          </p>
        )}
        {!batchExample &&
          flag.status === "estimate" &&
          portionEstimate(flag)?.unit === unit && (
            <p className={styles.context}>Current estimate {flag.estimate}</p>
          )}
        <div className={styles.measurement}>
          <label>
            {batchExample
              ? `Total for one ${batchExample.recipeName}`
              : purchasePortion
                ? null
                : flag.kind === "prep_yield"
                  ? "Batch yield"
                  : product
                    ? flag.productPack
                      ? `Drained weight per ${flag.productPack.label}`
                      : flag.purchaseUnit === "fl_oz"
                        ? "Weight per US fl oz"
                        : "Weight per item"
                    : "Amount"}
            <input
              type="number"
              inputMode="decimal"
              placeholder="Amount"
              aria-labelledby={
                purchasePortion ? "flag-review-title" : undefined
              }
              aria-describedby={
                prompt?.saved ? "previous-portion-measurement" : undefined
              }
              step="any"
              min="0"
              required
              value={amount}
              disabled={saving || stale}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          {units.length > 1 ? (
            <label>
              Unit
              <select
                value={unit}
                disabled={saving || stale}
                onChange={(e) => {
                  if (unit) setAmount("");
                  setUnit(e.target.value as FlagUnit | "");
                }}
              >
                {batchGroup && (
                  <option value="" disabled>
                    Choose unit
                  </option>
                )}
                {units.map((u) => (
                  <option key={u} value={u}>
                    {unitDescriptions[u]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span>
              {purchasePortion || batchGroup
                ? unit
                : unit && unitDescriptions[unit]}
            </span>
          )}
        </div>
        {groupRows?.(
          unit && Number.isFinite(value) && value > 0
            ? { quantity: value, unit }
            : undefined,
        )}
        {product && (
          <p className={styles.context}>
            This measurement applies wherever MOOYAH uses this supplier product.
          </p>
        )}
        {flag.kind === "prep_yield" ? (
          <p className={styles.context}>{batchYieldHistoryNote}</p>
        ) : (
          !reviewsRecipeMeasurement(flag) && (
            <p className={styles.context}>Effective {dateLabel(date)}</p>
          )
        )}
        {!product && !group && !state && !error && (
          <RecipeSkeleton variant="line" label="Checking affected recipes" />
        )}
        {!!affected.length && (
          <details className={styles.related}>
            <summary>
              {affected.length} affected{" "}
              {affected.length === 1 ? "recipe" : "recipes"}
            </summary>
            <ul>
              {affected.map((r) => (
                <li key={r.id}>{r.name}</li>
              ))}
            </ul>
          </details>
        )}
        {requiresAck && (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={ack}
              disabled={saving}
              onChange={(e) => setAck(e.target.checked)}
            />
            Apply to the affected recipes
          </label>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <footer className={styles.reviewFooter}>
          {stale ? (
            <button
              className={shared.primaryButton}
              type="button"
              onClick={onRefresh}
            >
              Refresh flags
            </button>
          ) : loadingError ? (
            <button
              className={shared.primaryButton}
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </button>
          ) : (
            <button
              className={shared.primaryButton}
              type="submit"
              disabled={saving || !ready}
            >
              {saving
                ? "Saving…"
                : group
                  ? `Save for ${portionGroupScope(group)}`
                  : purchasePortion
                    ? "Save"
                    : flag.kind === "portion"
                      ? "Save portion"
                      : "Save measurement"}
            </button>
          )}
        </footer>
      </form>
    </section>
  );
}

const unitDescriptions: Record<FlagUnit, string> = {
  oz: "Ounces by weight (oz)",
  lb: "Pounds by weight (lb)",
  "fl oz": "US fluid ounces (fl oz)",
  ea: "Each",
};
