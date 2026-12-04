import type { RecipeLine } from "./recipeEditorApi";
import { editablePortionUnit } from "./recipeEditorDisplay";

export function recipeWeight(line?: Pick<RecipeLine, "quantity" | "unit">) {
  if (!line || line.quantity === null || line.quantity <= 0) return null;
  const unit = editablePortionUnit(line.unit);
  if (unit !== "oz" && unit !== "lb") return null;
  const ounces = line.quantity * (unit === "lb" ? 16 : 1);
  return Number.isFinite(ounces)
    ? { ounces, label: `${line.quantity} ${unit}` }
    : null;
}

export function weightPerFluidOunce(ounces: number, measuredVolume: string) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(measuredVolume.trim())) return null;
  const volume = Number(measuredVolume);
  const ratio = ounces / volume;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}
