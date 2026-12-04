import { batchYieldHistoryNote } from "./recipeEditorDisplay";
import type { RecipeLineQuestion } from "./recipeLineFlags";
import type { RecipeFlagsResponse } from "./recipeFlagsApi";
import styles from "./RecipeLineFlagDialog.module.css";

export function RecipeFlagScope({
  data,
  item: { flag, question },
  selectedCount,
}: {
  data: RecipeFlagsResponse;
  item: RecipeLineQuestion;
  selectedCount: number;
}) {
  const target = flag.purchasePortion?.ingredientName || flag.targetName;
  let scope: string;
  let separate: string[] = [];
  if (flag.kind === "prep_yield") {
    scope = `One batch yield for every recipe using ${flag.recipeName}. ${batchYieldHistoryNote}`;
  } else if (flag.kind === "product_measurement") {
    scope = `This measurement applies to recipes using ${flag.productName || target}.`;
  } else if (flag.portionGroup) {
    scope = `Each recipe uses this measurement for ${target}, scaled to its workbook quantity.`;
  } else {
    scope =
      question.type === "shared"
        ? `Applies to ${selectedCount} selected ${selectedCount === 1 ? "recipe" : "recipes"}.`
        : `Applies to the ${target} portion in ${flag.recipeName}.`;
    const members = new Set(
      question.type === "shared" ? question.group.memberIds : [flag.id],
    );
    if (flag.workbookLine?.unit) {
      separate = [
        ...new Set(
          data.flags
            .filter(
              (other) =>
                other.kind === "portion" &&
                !other.portionGroup &&
                !members.has(other.id) &&
                other.targetSource.id === flag.targetSource.id &&
                other.workbookLine?.unit === flag.workbookLine?.unit,
            )
            .map((other) => other.recipeName),
        ),
      ];
    }
  }
  return (
    <div className={styles.scope}>
      <strong>{scope}</strong>
      {separate.length > 0 && (
        <span>Separate portions in {separate.join(", ")}.</span>
      )}
    </div>
  );
}
