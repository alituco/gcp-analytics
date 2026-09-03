export function parseRecipeAllergens(value?: string | null): string[] {
  if (!value?.trim()) return [];

  return [
    ...new Set(
      value
        .split(/[;,]/)
        .map((allergen) => allergen.trim())
        .filter(Boolean),
    ),
  ];
}
