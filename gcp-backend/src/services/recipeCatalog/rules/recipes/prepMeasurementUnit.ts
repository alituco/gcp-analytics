// Both MOOYAH tea preps produce brewed tea. The dry ingredients have different units.
export function workbookPrepYieldUnit(
  brandKey: string | undefined,
  sourceId: string | null | undefined,
): "fl oz" | null {
  return brandKey === "mooyah" && (sourceId === "2033" || sourceId === "2034")
    ? "fl oz"
    : null;
}
