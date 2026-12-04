import { useRef, useState } from "react";
import { ApiError } from "@/src/lib/api/client";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  saveProductMeasurement,
  type ProductMeasurementOption,
} from "./recipeEditorApi";
import { dateLabel } from "./recipeEditorDisplay";
import { weightPerFluidOunce } from "./recipeVolume";
import styles from "./RecipeEditor.module.css";

export function InlineProductMeasurement({
  product,
  portion,
  showProductName,
  date,
  onRefresh,
}: {
  product: ProductMeasurementOption;
  portion: { ounces: number; label: string };
  showProductName: boolean;
  date: string;
  onRefresh: (notice: string) => void;
}) {
  const [input, setInput] = useState("");
  const [editing, setEditing] = useState(product.weightOz === null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const volume = product.purchaseUnit === "fl_oz";
  const value = Number(input);
  const ratio = volume
    ? weightPerFluidOunce(portion.ounces, input)
    : Number.isFinite(value) && value > 0
      ? value
      : null;
  const knownVolume =
    product.weightOz === null ? null : portion.ounces / product.weightOz;

  async function save() {
    if (busy.current || ratio === null) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      await saveProductMeasurement({
        ingredientId: product.ingredientId,
        productId: product.productId,
        purchaseUnit: product.purchaseUnit,
        weightOz: ratio,
        expectedWeightOz: product.weightOz,
        effectiveDate: date,
      });
      onRefresh(
        volume
          ? `Saved ${input.trim()} US fl oz for ${portion.label} of ${product.productName}.`
          : `Saved ${input.trim()} oz per piece of ${product.productName}.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onRefresh(
          "This product measurement changed. Review its latest value before saving again.",
        );
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not save the measurement. Try again.",
        );
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <p className={styles.volumeSummary}>
        {showProductName && <>{product.productName} · </>}
        {knownVolume === null
          ? "Product measurement needed."
          : volume
            ? `${portion.label} by weight ≈ ${Number(knownVolume.toPrecision(5))} US fl oz.`
            : `${product.weightOz} oz per piece.`}{" "}
        <button
          type="button"
          className={styles.measurementButton}
          onClick={() => setEditing(true)}
        >
          {knownVolume === null ? "Add measurement" : "Edit measurement"}
        </button>
      </p>
    );
  }

  return (
    <div className={styles.volumeMeasurement}>
      <div className={styles.volumeControls}>
        <label className={styles.label}>
          {volume
            ? `How many fl oz does ${portion.label} of ${product.productName} measure?`
            : `How many oz does one piece of ${product.productName} weigh?`}
          <span className={styles.volumeAmount}>
            <input
              type="text"
              placeholder="Amount"
              inputMode="decimal"
              autoComplete="off"
              value={input}
              disabled={saving}
              onChange={(event) => {
                setInput(event.target.value);
                setError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void save();
                }
              }}
            />
            <span>{volume ? "fl oz" : "oz"}</span>
          </span>
        </label>
        <button
          type="button"
          className={shared.secondaryButton}
          disabled={saving || ratio === null}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save measurement"}
        </button>
        <button
          type="button"
          className={styles.measurementButton}
          disabled={saving}
          onClick={() => {
            setInput("");
            setError("");
            setEditing(false);
          }}
        >
          Cancel
        </button>
      </div>
      <small>
        Applies to {product.productName} in all MOOYAH recipes from{" "}
        {dateLabel(date)}. You can also save the recipe and answer later in
        Flags.
      </small>
      {knownVolume !== null && (
        <small>
          {volume
            ? `Current volume: ${Number(knownVolume.toPrecision(5))} US fl oz.`
            : `Current weight: ${product.weightOz} oz per piece.`}
        </small>
      )}
      {input !== "" && ratio === null && (
        <small>Enter a measurement greater than zero.</small>
      )}
      {error && (
        <p role="alert" className={styles.notice}>
          {error}
        </p>
      )}
    </div>
  );
}
