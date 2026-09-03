import React from "react";

import styles from "./ReciprofityRecipeViewer.module.css";
import { parseRecipeAllergens } from "./allergenParsing";

export function RecipeAllergenPills({ value }: { value?: string | null }) {
  const allergens = parseRecipeAllergens(value);

  if (allergens.length === 0) {
    return <span className={styles.allergensUnavailable}>—</span>;
  }

  return (
    <span className={styles.allergenPills} aria-label={allergens.join(", ")}>
      {allergens.map((allergen) => (
        <span className={styles.allergenPill} key={allergen}>
          {allergen}
        </span>
      ))}
    </span>
  );
}
