import type {
  CatalogProductMatchReviewDecision,
  CatalogProduct,
} from "./types";

/** A saved identity review takes precedence over older matching evidence. */
export function productMatchStatus(product: {
  reviewDecision?: CatalogProductMatchReviewDecision;
  matchKind?: string | null;
  mappingStatus?: CatalogProduct["mappingStatus"];
}) {
  if (product.reviewDecision === "good")
    return { label: "Approved match", state: "approved" as const };
  if (product.reviewDecision === "bad")
    return {
      label: "Wrong match · excluded from costs",
      state: "excluded" as const,
    };
  if (product.reviewDecision === "unsure")
    return { label: "Unsure · Needs review", state: "pending" as const };
  if (product.matchKind === "ingredient_equivalent")
    return {
      label: "Ingredient equivalent · Needs review",
      state: "pending" as const,
    };
  if (product.mappingStatus === "needs_review")
    return { label: "Needs review", state: "pending" as const };
  if (product.mappingStatus === "accepted")
    return { label: "Accepted match", state: "source" as const };
  if (product.mappingStatus === "source_match")
    return { label: "Source match", state: "source" as const };
  return null;
}
