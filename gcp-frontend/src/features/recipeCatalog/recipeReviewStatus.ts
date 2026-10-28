import type { CatalogHistoricalCost } from "./types";

export function recipeReviewStatus(summary?: CatalogHistoricalCost | null) {
  if (!summary) return null;
  const confirmations = [
    ...new Set(
      [
        ...(summary.opsConfirmations ?? []),
        ...summary.componentCosts.flatMap(
          (line) => line.opsConfirmations ?? [],
        ),
      ].filter(Boolean),
    ),
  ];
  const assumptions = [
    ...new Set(
      [
        ...(summary.assumptions ?? []),
        ...summary.componentCosts.flatMap((line) => line.assumptions ?? []),
      ].filter(Boolean),
    ),
  ];
  return {
    label:
      !summary.complete || summary.total === null
        ? "Missing information"
        : assumptions.length
          ? "Uses estimates"
          : "From source data",
    confirmations,
    assumptions,
  };
}
